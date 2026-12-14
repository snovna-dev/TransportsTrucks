import { extractPdfText, type PdfExtractionResult } from "../lib/manifiestos_parser/pdf";
import { checkManifestDocument } from "../lib/manifiestos_parser/document-check";
import { normalizeLine } from "../lib/manifiestos_parser/section-parser";
import {
  parseManifestDocument,
  summarizeConfidence,
  type ManifestVariant,
} from "../lib/manifiestos_parser/manifest-parser";
import {
  getConfidenceAction,
  ManifestExtractionSchema,
} from "../schemas/manifest-extraction.schema";
import {
  FIELD_CONFIDENCE_OK,
  getFieldDefinitions,
  getFieldLabel,
  type FieldRequirement,
} from "../lib/manifest-fields";
import type {
  ExtractedField,
  ManifestExtraction,
} from "../types/manifest-extraction";

export type ExtractionAction =
  | "AUTO_SAVE"
  | "SAVE_FOR_REVIEW"
  | "MANUAL_REVIEW";

export interface ExtractionReviewField {
  path: string;
  label: string;
  value: unknown;
  confidence: number;
  section: string;
  requirement: FieldRequirement;
  reason: "MISSING" | "LOW_CONFIDENCE";
  /** true = impide guardar automáticamente; debe revisarse. */
  required: boolean;
}

export interface ExtractionEvaluation {
  overallConfidence: number;
  action: ExtractionAction;
  summary: ReturnType<typeof summarizeConfidence>;
  reviewFields: ExtractionReviewField[];
  blockingReviewFields: ExtractionReviewField[];
}

export interface ExtractionServiceResult extends ExtractionEvaluation {
  extraction: ManifestExtraction;
  /** Texto de las páginas asociadas a este manifiesto. */
  rawText: string;
  pageCount: number;
  hasText: boolean;
  /** Formato de PDF detectado (OPL, RNDC_B, PACAR, TANQUES o DESCONOCIDO). */
  variant: ManifestVariant;
  /** Página del formulario que se usó para extraer el manifiesto. */
  firstPage: number;
}

/** Campos sin los cuales no se puede guardar el Manifest. */
export function getRequiredExtractionFields() {
  return getFieldDefinitions(0).filter((field) => field.requirement === "MUST_HAVE").map(
    (field) => field.path,
  );
}

function locateField(extraction: ManifestExtraction, path: string) {
  const parts = path.split(".");
  const key = parts.pop()!;
  let parent: unknown = extraction;
  for (const part of parts) {
    if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, part)) return undefined;
    parent = (parent as Record<string, unknown>)[part];
  }
  if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) return undefined;
  return { container: parent as Record<string, ExtractedField<unknown>>, key };
}

export function getExtractedField(
  extraction: ManifestExtraction,
  path: string,
): ExtractedField<unknown> | undefined {
  const location = locateField(extraction, path);
  return location?.container[location.key];
}

export function setExtractedField(
  extraction: ManifestExtraction,
  path: string,
  field: ExtractedField<unknown>,
) {
  const location = locateField(extraction, path);
  if (!location) {
    throw new Error(`Campo desconocido: ${path}`);
  }
  location.container[location.key] = field;
}

function isBlocking(requirement: FieldRequirement, field: ExtractedField<unknown>) {
  if (field.confidence > FIELD_CONFIDENCE_OK) return false;
  if (requirement === "MUST_HAVE" || requirement === "EXPECTED") return true;
  if (requirement === "OPTIONAL_CHECKED") return field.value !== null;
  return false;
}

/**
 * Calcula la confianza global y los campos a revisar.
 *
 * - La confianza global es la mínima entre los campos obligatorios/esperados
 *   y los opcionales verificables que sí vinieron en el PDF.
 * - Un campo opcional ausente (p. ej. semirremolque o SOAT en algunas
 *   variantes) no bloquea el guardado.
 */
export function evaluateExtraction(extraction: ManifestExtraction): ExtractionEvaluation {
  const reviewFields: ExtractionReviewField[] = [];
  const confidences: number[] = [];

  for (const definition of getFieldDefinitions(extraction.additionalRemittances?.length ?? 0)) {
    const field = getExtractedField(extraction, definition.path);
    if (!field) continue;

    const counts =
      definition.requirement === "MUST_HAVE" ||
      definition.requirement === "EXPECTED" ||
      (definition.requirement === "OPTIONAL_CHECKED" && field.value !== null);
    if (counts) confidences.push(field.confidence);

    if (field.confidence > FIELD_CONFIDENCE_OK) continue;

    const blocking = isBlocking(definition.requirement, field);
    // Los opcionales ausentes no aportan nada a la revisión.
    if (!blocking && field.value === null) continue;

    reviewFields.push({
      path: definition.path,
      label: getFieldLabel(definition.path),
      value: field.value,
      confidence: field.confidence,
      section: field.section,
      requirement: definition.requirement,
      reason: field.value === null ? "MISSING" : "LOW_CONFIDENCE",
      required: blocking,
    });
  }

  const overallConfidence = confidences.length ? Math.min(...confidences) : 0;

  return {
    overallConfidence,
    action: getConfidenceAction(overallConfidence),
    summary: summarizeConfidence(extraction),
    reviewFields,
    blockingReviewFields: reviewFields.filter((field) => field.required),
  };
}

export function validateExtraction(
  extraction: ManifestExtraction,
): ManifestExtraction {
  return ManifestExtractionSchema.parse(extraction);
}

const AUTHORIZATION_PATTERN =
  /AUTORIZACI[OÓ]N\s*(?:N[O°º]\.?|#)?\s*:?\s*([0-9][0-9 ]{4,}[0-9])/i;

/**
 * Algunas variantes (p. ej. Pacar) traen la autorización fuera de la página 1.
 * Si el parser no la encontró, se busca en las demás páginas. Nunca se inventa:
 * si aparece, se marca con confianza 0.9 para que el usuario la confirme.
 */
interface PageText {
  page: number;
  text: string;
}

function completeFromOtherPages(extraction: ManifestExtraction, otherPages: PageText[]) {
  const authorization = extraction.manifest.authorizationNumber;
  if (authorization.value !== null) return;

  for (const { page, text } of otherPages) {
    const match = AUTHORIZATION_PATTERN.exec(text);
    if (match) {
      extraction.manifest.authorizationNumber = {
        value: match[1].replace(/\s+/g, ""),
        confidence: 0.9,
        source: "PDF_TEXT",
        section: authorization.section,
        matchedLabel: `Autorización (página ${page})`,
      };
      return;
    }
  }
}

export async function extractManifestFromPdf(
  input: Buffer | Uint8Array,
): Promise<ExtractionServiceResult> {
  return extractManifestFromPdfData(await extractPdfText(input));
}

function parsePage(pdf: PdfExtractionResult, page: PageText) {
  try {
    const parsed = parseManifestDocument({ text: page.text, firstPageItems: pdf.items[page.page - 1] });
    return { ...parsed, extraction: validateExtraction(parsed.extraction) };
  } catch (error) {
    throw new Error("No fue posible validar la extracción del manifiesto.", {
      cause: error,
    });
  }
}

interface ManifestPage extends PageText, ReturnType<typeof parsePage> {
  role: "ORIGINAL" | "COPIA" | null;
  body: string;
}

interface DocumentPages {
  preferred: ManifestPage;
  pages: PageText[];
  manifestNumber: ExtractedField<string>;
  authorizationNumber: ExtractedField<string>;
}

const PAGE_ROLE = /^(ORIGINAL|COPIA)(?: DEL MANIFIESTO)?$/;
const pageRolePriority = { ORIGINAL: 2, COPIA: 0 };

function manifestPage(pdf: PdfExtractionResult, page: PageText): ManifestPage {
  const lines = page.text.split("\n").map(normalizeLine);
  const footer = lines.findLast((line) => PAGE_ROLE.test(line));
  const marker = footer?.match(PAGE_ROLE)?.[1];
  const role = marker === "ORIGINAL" || marker === "COPIA" ? marker : null;
  return { ...page, ...parsePage(pdf, page), role, body: lines.filter((line) => !PAGE_ROLE.test(line)).join("\n") };
}

function identifier(field: ExtractedField<string>) {
  return field.value ? normalizeLine(field.value).replace(/\s+/g, "") : null;
}

function sameManifest(group: DocumentPages, candidate: ManifestPage) {
  const { manifestNumber, authorizationNumber } = candidate.extraction.manifest;
  const number = identifier(manifestNumber);
  const existingNumber = identifier(group.manifestNumber);
  if (number && existingNumber) return number === existingNumber;

  const authorization = identifier(authorizationNumber);
  const existingAuthorization = identifier(group.authorizationNumber);
  if (authorization && existingAuthorization) return authorization === existingAuthorization;

  return candidate.role !== null && group.preferred.role !== null && candidate.body === group.preferred.body;
}

function extractionResult(
  pdf: PdfExtractionResult,
  group: DocumentPages,
): ExtractionServiceResult {
  const { extraction, variant, page } = group.preferred;
  if (extraction.manifest.manifestNumber.value === null) extraction.manifest.manifestNumber = group.manifestNumber;
  if (extraction.manifest.authorizationNumber.value === null) {
    completeFromOtherPages(extraction, group.pages.filter((other) => other.page !== page));
  }
  return {
    extraction,
    rawText: group.pages.map(({ text }) => text).join("\n\n").trim(),
    pageCount: pdf.pageCount,
    hasText: pdf.hasText,
    variant,
    firstPage: page,
    ...evaluateExtraction(extraction),
  };
}

/** Identifica los manifiestos por página. Las hojas ORIGINAL/COPIA del mismo
 * manifiesto forman un solo documento, con preferencia por el original. */
export function extractManifestsFromPdfData(pdf: PdfExtractionResult): ExtractionServiceResult[] {
  const groups: DocumentPages[] = [];
  let current: DocumentPages | undefined;
  for (const [index, text] of pdf.pageTexts.entries()) {
    const page = { page: index + 1, text };
    if (!checkManifestDocument(text).ok) {
      current?.pages.push(page);
      continue;
    }

    const candidate = manifestPage(pdf, page);
    const { manifestNumber, authorizationNumber } = candidate.extraction.manifest;
    current = groups.find((group) => sameManifest(group, candidate));
    if (!current) {
      current = { preferred: candidate, pages: [page], manifestNumber, authorizationNumber };
      groups.push(current);
      continue;
    }

    current.pages.push(page);
    if (current.manifestNumber.value === null) current.manifestNumber = manifestNumber;
    if (current.authorizationNumber.value === null) current.authorizationNumber = authorizationNumber;
    const priority = candidate.role ? pageRolePriority[candidate.role] : 1;
    const currentPriority = current.preferred.role ? pageRolePriority[current.preferred.role] : 1;
    if (priority > currentPriority) current.preferred = candidate;
  }
  return groups.map((group) => extractionResult(pdf, group));
}

/** Devuelve el primer manifiesto para los consumidores que procesan uno a la vez. */
export function extractManifestFromPdfData(pdf: PdfExtractionResult): ExtractionServiceResult {
  const first = extractManifestsFromPdfData(pdf)[0];
  if (first) return first;
  const preferred = manifestPage(pdf, { page: 1, text: pdf.text });
  return extractionResult(pdf, {
    preferred,
    pages: pdf.pageTexts.map((text, index) => ({ page: index + 1, text })),
    manifestNumber: preferred.extraction.manifest.manifestNumber,
    authorizationNumber: preferred.extraction.manifest.authorizationNumber,
  });
}

export async function extractManifestFromPdfFile(
  filePath: string,
): Promise<ExtractionServiceResult> {
  const { readFile } = await import("node:fs/promises");
  const buffer = await readFile(filePath);
  return extractManifestFromPdf(buffer);
}

