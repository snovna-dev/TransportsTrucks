import Link from "next/link";
import { ManifestStatus } from "./ManifestStatus";

export interface PdfManifestJob {
  id: bigint | string;
  firstPage: number | null;
  status: string;
  manifestId: bigint | string | null;
  manifest: { manifestNumber: string } | null;
}

export function PdfManifestLinks({ documents, activeJobId }: {
  documents: PdfManifestJob[];
  activeJobId?: bigint;
}) {
  if (documents.length < 2) return null;

  return (
    <ul className="space-y-1 rounded-md border px-3 py-2 text-sm" aria-label="Manifiestos del PDF">
      {documents.map((document) => {
        const title = document.manifest?.manifestNumber ?? `Manifiesto de la página ${document.firstPage ?? 1}`;
        const active = activeJobId === document.id;
        const href = document.status === "COMPLETED" && document.manifestId !== null
          ? `/manifests/${document.manifestId}`
          : `/manifests/review/${document.id}`;
        return (
          <li key={document.id.toString()} className="flex flex-wrap items-center gap-2">
            <ManifestStatus status={document.status} />
            {active ? <span aria-current="page">{title}</span> : <Link className="text-blue-700 hover:underline" href={href}>{title}</Link>}
          </li>
        );
      })}
    </ul>
  );
}
