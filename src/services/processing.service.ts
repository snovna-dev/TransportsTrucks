import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma";
import { readPdf } from "../lib/storage";
import { ManifestJobStatus } from "../generated/prisma/enums";
import { extractPdfText, type PdfExtractionResult } from "../lib/manifiestos_parser/pdf";
import { checkManifestPdf } from "../lib/manifiestos_parser/document-check";
import { extractManifestsFromPdfData, type ExtractionAction, type ExtractionServiceResult } from "./extraction.service";
import { ManifestValidationError, persistManifest } from "./manifest.service";
import {
    getManifestJobPdfSource,
    listPdfManifestJobs,
    markManifestJobError,
    STALE_PROCESSING_MS,
} from "./manifest-job.service";
import { toStoredExtraction } from "./stored-extraction";

export interface ProcessManifestJobResult {
    jobId: bigint;
    status: ManifestJobStatus;
    manifestId: bigint | null;
    overallConfidence: number | null;
    action: ExtractionAction | null;
    blockingFields: number;
    skipped: boolean;
    error?: string;
    documents?: Awaited<ReturnType<typeof listPdfManifestJobs>>;
}

export function manifestPdfUrl(jobId: bigint, firstPage?: number | null) {
    return `/api/manifest-jobs/${jobId}/pdf${firstPage && firstPage > 1 ? `#page=${firstPage}` : ""}`;
}

async function claimJob(jobId: bigint, force: boolean) {
    const now = new Date();
    const statuses: ManifestJobStatus[] = [
        ManifestJobStatus.UPLOADED, ManifestJobStatus.QUEUED, ManifestJobStatus.ERROR,
    ];
    if (force) statuses.push(ManifestJobStatus.REVIEW_REQUIRED, ManifestJobStatus.COMPLETED);

    const claim = await prisma.manifestJob.updateMany({
        where: {
            id: jobId,
            OR: [
                { status: { in: statuses } },
                {
                    status: ManifestJobStatus.PROCESSING,
                    startedAt: { lt: new Date(now.getTime() - STALE_PROCESSING_MS) },
                },
            ],
        },
        data: {
            status: ManifestJobStatus.PROCESSING,
            attempts: { increment: 1 },
            startedAt: now,
            completedAt: null,
            errorMessage: null,
            updatedAt: now,
        },
    });
    const job = await prisma.manifestJob.findUniqueOrThrow({
        where: { id: jobId },
        select: {
            id: true,
            status: true,
            manifestId: true,
            overallConfidence: true,
            sourceJobId: true,
            firstPage: true,
        },
    });
    return { job, claimed: claim.count === 1 };
}

type Job = Awaited<ReturnType<typeof claimJob>>["job"];
type PdfSource = NonNullable<Awaited<ReturnType<typeof getManifestJobPdfSource>>>;

function jobResult(
    job: Job,
    status: ManifestJobStatus,
    extraction?: ExtractionServiceResult,
): ProcessManifestJobResult {
    return {
        jobId: job.id,
        status,
        manifestId: job.manifestId,
        overallConfidence: extraction?.overallConfidence ?? (job.overallConfidence === null ? null : Number(job.overallConfidence)),
        action: extraction?.action ?? null,
        blockingFields: extraction?.blockingReviewFields.length ?? 0,
        skipped: false,
    };
}

async function markReviewRequired(jobId: bigint, errorMessage: string | null) {
    await prisma.manifestJob.update({
        where: { id: jobId },
        data: { status: ManifestJobStatus.REVIEW_REQUIRED, errorMessage, completedAt: null, updatedAt: new Date() },
    });
}

async function persistJobExtraction(
    job: Job,
    source: PdfSource,
    result: ExtractionServiceResult,
    requireReview = false,
) {
    try {
        await prisma.manifestJob.update({
            where: { id: job.id },
            data: {
                firstPage: result.firstPage,
                rawText: result.rawText,
                extractedJson: toStoredExtraction(result) as object,
                overallConfidence: result.overallConfidence,
                updatedAt: new Date(),
            },
        });

        if (requireReview || result.blockingReviewFields.length > 0) {
            await markReviewRequired(job.id, null);
            return jobResult(job, ManifestJobStatus.REVIEW_REQUIRED, result);
        }

        const persisted = await persistManifest({
            extractionResult: result,
            pdfFileName: source.originalFileName,
            pdfFileHash: source.fileHash,
            pdfFileUrl: manifestPdfUrl(job.id, result.firstPage),
            jobId: job.id,
        });
        return { ...jobResult(job, ManifestJobStatus.COMPLETED, result), manifestId: persisted.manifestId };
    } catch (error) {
        const message = error instanceof Error ? error.message : "No fue posible guardar el manifiesto.";
        console.error(`persistJobExtraction(${job.id})`, error);
        if (error instanceof ManifestValidationError) {
            await markReviewRequired(job.id, message);
            return { ...jobResult(job, ManifestJobStatus.REVIEW_REQUIRED, result), error: message };
        }
        await markManifestJobError(job.id, message);
        return { ...jobResult(job, ManifestJobStatus.ERROR, result), error: message };
    }
}

/** Cada manifiesto del PDF se procesa y revisa por separado. El job raíz conserva
 * el archivo y los jobs de las otras páginas lo referencian. */
export async function processManifestJob(
    jobId: bigint,
    options: { force?: boolean; pdf?: PdfExtractionResult } = {},
): Promise<ProcessManifestJobResult> {
    const { job, claimed } = await claimJob(jobId, options.force ?? false);
    const sourceJobId = job.sourceJobId ?? job.id;
    if (!claimed) {
        return { ...jobResult(job, job.status), skipped: true, documents: await listPdfManifestJobs(sourceJobId) };
    }

    // La reextracción de un cargue aprobado deja el manifiesto guardado disponible hasta la nueva confirmación.
    const requireReview = Boolean(options.force && job.manifestId !== null);
    try {
        const source = await getManifestJobPdfSource(jobId);
        if (!source) throw new Error("El cargue no tiene un PDF asociado.");
        const pdf = options.pdf ?? await extractPdfText(await readPdf(source));
        const check = checkManifestPdf(pdf.pageTexts);
        if (!check.ok) throw new Error(check.reason);

        const documents = extractManifestsFromPdfData(pdf);
        if (job.sourceJobId) {
            const document = documents.find((document) => document.firstPage === job.firstPage);
            if (!document) throw new Error("No se encontró la página de este manifiesto dentro del PDF.");
            return await persistJobExtraction(job, source, document, requireReview);
        }

        const [first, ...remaining] = documents;
        if (!first) throw new Error("El PDF no contiene manifiestos que puedan procesarse.");

        // Registra primero todos los jobs para que un reintento pueda continuar con los pendientes.
        const extraJobs = await Promise.all(remaining.map(async (document) => {
            const fileHash = createHash("sha256").update(`manifest-page:${source.fileHash}:${document.firstPage}`).digest("hex");
            const child = await prisma.manifestJob.upsert({
                where: { fileHash },
                update: {},
                create: {
                    fileHash,
                    originalFileName: source.originalFileName,
                    fileSize: source.fileSize,
                    sourceJobId: job.id,
                    firstPage: document.firstPage,
                    status: ManifestJobStatus.QUEUED,
                },
                select: { id: true },
            });
            return { id: child.id, document };
        }));
        for (const extra of extraJobs) {
            const child = await claimJob(extra.id, false);
            if (child.claimed) await persistJobExtraction(child.job, source, extra.document);
        }

        const result = await persistJobExtraction(job, source, first, requireReview);
        return { ...result, documents: await listPdfManifestJobs(sourceJobId) };
    } catch (error) {
        const message = error instanceof Error ? error.message : "Error desconocido al procesar el PDF.";
        console.error(`processManifestJob(${jobId})`, error);
        await markManifestJobError(jobId, message);
        return { ...jobResult(job, ManifestJobStatus.ERROR), error: message };
    }
}
