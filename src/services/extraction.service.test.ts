import assert from "node:assert/strict";
import test from "node:test";
import type { PdfExtractionResult } from "../lib/manifiestos_parser/pdf";
import { extractManifestsFromPdfData } from "./extraction.service";

function manifestPage(number: string, authorization: string, label: "COPIA" | "ORIGINAL") {
  return [
    "MANIFIESTO ELECTRONICO DE CARGA",
    "MANIFIESTO:",
    number,
    "AUTORIZACION:",
    authorization,
    "VALOR TOTAL DEL VIAJE",
    "RETENCION EN LA FUENTE",
    "NETO A PAGAR",
    label,
  ].join("\n");
}

test("prefiere el original a su copia y conserva los otros manifiestos del PDF", () => {
  const pageTexts = [
    "PORTADA",
    manifestPage("000000001001M", "100000001", "COPIA"),
    manifestPage("000000001001M", "100000001", "ORIGINAL"),
    manifestPage("000000001002M", "100000002", "ORIGINAL"),
  ];
  const pdf: PdfExtractionResult = {
    text: pageTexts[0]!,
    layoutText: pageTexts[0]!,
    pageTexts,
    fullText: pageTexts.join("\n\n"),
    pageCount: pageTexts.length,
    hasText: true,
    items: pageTexts.map(() => []),
  };

  assert.deepEqual(
    extractManifestsFromPdfData(pdf).map((result) => [result.extraction.manifest.manifestNumber.value, result.firstPage]),
    [["000000001001M", 3], ["000000001002M", 4]],
  );
});
