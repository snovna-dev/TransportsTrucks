import assert from "node:assert/strict";
import test from "node:test";
import type { GridItem } from "./layout-grid";
import { normalizeLine } from "./section-parser";
import { parseRndcBTemplate } from "./template-parsers";

type TextBox = [text: string, x: number, width: number, y: number];

function grid(boxes: TextBox[]): GridItem[] {
  return boxes
    .map(([text, x, width, y]) => ({ text, norm: normalizeLine(text), x, x2: x + width, y }))
    .sort((a, b) => b.y - a.y || a.x - b.x);
}

test("lee ambas remesas RNDC sin mezclar producto, partes ni dueño de póliza", () => {
  const items = grid([
    ["Dueño Póliza", 710, 43, 428],
    ["Nro.Remesa", 40, 34, 416],
    ["UnidadMedida", 90, 39, 416],
    ["Cantidad", 142, 24, 416],
    ["Naturaleza Carga", 181, 47, 416],
    ["Empaque - Producto Transportado", 271, 92, 416],
    ["Identificación - Nombre - Dirección", 413, 127, 416],
    ["Identificación - Nombre - Dirección", 564, 127, 416],
    ["0000011001", 35, 44, 401],
    ["Kg", 106, 7, 403],
    ["12.000", 144, 19, 403],
    ["GENERAL", 192, 24, 403],
    ["CONTENED", 237, 34, 403],
    ["000215", 273, 20, 403],
    ["OR 40 PIES", 238, 33, 395],
    ["MAQUINARIA", 273, 52, 395],
    ["900001001 - REMITENTE UNO | AVENIDA", 401, 146, 405],
    ["CENTRAL, SECTOR INDUSTRIAL", 401, 145, 399],
    ["900001002 - DESTINATARIO UNO | DIRECCIÓN", 555, 144, 406],
    ["TERMINAL DE CARGA Y CENTRO LOGÍSTICO", 555, 130, 400],
    ["TRANSPORTADORA EJEMPLO", 712, 47, 404],
    ["0000011002", 35, 44, 377],
    ["Kg", 106, 7, 379],
    ["3.000", 144, 19, 379],
    ["GENERAL", 192, 24, 379],
    ["CAJAS", 237, 24, 379],
    ["000522", 273, 20, 379],
    ["REPUESTOS", 273, 49, 372],
    ["900001002 - DESTINATARIO UNO | DIRECCIÓN", 401, 145, 381],
    ["900001001 - REMITENTE UNO | AVENIDA", 555, 144, 382],
    ["OTRA TRANSPORTADORA", 711, 47, 380],
    ["VALORES", 111, 36, 350],
  ]);

  const extraction = parseRndcBTemplate(items);
  assert.equal(extraction.additionalRemittances?.length, 1);
  assert.equal(extraction.manifest.policyOwnerName.value, "TRANSPORTADORA EJEMPLO");
  assert.equal(extraction.sender.identificationNumber.value, "900001001");
  assert.equal(extraction.sender.name.value, "REMITENTE UNO");
  assert.equal(extraction.recipient.identificationNumber.value, "900001002");
  assert.equal(extraction.recipient.name.value, "DESTINATARIO UNO");
  assert.equal(extraction.cargo.remittanceNumber.value, "0000011001");
  assert.equal(extraction.cargo.measurementUnit.value, "KG");
  assert.equal(extraction.cargo.quantity.value, 12000);
  assert.equal(extraction.cargo.nature.value, "GENERAL");
  assert.equal(extraction.cargo.packaging.value, "CONTENEDOR 40 PIES");
  assert.equal(extraction.cargo.productCode.value, "000215");
  assert.equal(extraction.cargo.transportedProduct.value, "MAQUINARIA");
  const second = extraction.additionalRemittances?.[0];
  assert.equal(second?.cargo.remittanceNumber.value, "0000011002");
  assert.equal(second?.cargo.quantity.value, 3000);
  assert.equal(second?.cargo.transportedProduct.value, "REPUESTOS");
  assert.equal(second?.sender.identificationNumber.value, "900001002");
  assert.equal(second?.recipient.identificationNumber.value, "900001001");
  assert.equal(second?.policyOwnerName.value, "OTRA TRANSPORTADORA");
});
