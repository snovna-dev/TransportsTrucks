# TransportsTrucks — Contexto de sesión

## Corte del proyecto

| Referencia | Estado |
| --- | --- |
| Fecha de revisión | 14 de diciembre de 2026 |
| Checkout revisado | `C:\Users\USUARIO\Documents\GitHub\TransportsTrucks` |
| Rama y base | `develop`, commit `06e1eba` (doble remesa). La revisión incorpora el pie de página de la copia de trabajo. |
| Versión visible | `0.1.0`, leída desde `package.json` en el layout global |
| Alcance de uso | Operación interna para una persona y una empresa como alcance original. El modelo admite registros de distintas empresas y el dashboard permite filtrarlos. Las pantallas tienen acceso directo, sin cuentas de usuario ni roles. |
| Destino de despliegue acordado | Netlify para la aplicación y Clever Cloud como referencia de PostgreSQL |

Este archivo refleja el código y la configuración del repositorio en el corte indicado. El [README](README.md) reúne los pasos de arranque y el [diagrama](docs/arquitectura.png) muestra el recorrido de los datos y las carpetas.

## Funcionalidades disponibles

- **Cargue:** formulario de archivos PDF digitales, validación de tamaño, firma PDF y contenido de manifiesto, deduplicación por SHA-256 y reintento del cargue cuando el estado lo permite.
- **Extracción:** reconstrucción del texto por coordenadas en todas las páginas, detección automática de formato, normalización, validación Zod y evaluación de confianza por campo.
- **Varios documentos:** agrupación por identidad dentro del PDF, prioridad de la hoja «ORIGINAL» frente a «COPIA» y jobs independientes para los manifiestos distintos. El PDF original se comparte entre los jobs del mismo archivo.
- **Varias remesas:** los lectores por coordenadas RNDC y OPL separan filas y conservan el producto, la cantidad, las partes y el tomador de póliza de cada remesa.
- **Revisión:** listado de pendientes y errores, vista de PDF y formulario, borradores, auditoría de cambios, aprobación y reextracción desde el archivo almacenado.
- **Consulta:** listado con búsqueda, detalle del viaje, remesas, entidades, correcciones y acceso al PDF. El dashboard agrega viajes, pagos y carga por mes, empresa, ruta, placa y conductor. La exportación CSV usa los filtros de fecha, empresa, placa y conductor del dashboard.

## Responsabilidades del código

| Área | Archivos o carpetas |
| --- | --- |
| Pantallas y navegación | `src/app/manifests/` para cargue, consulta y revisión. `src/app/dashboard/` para reportes. `src/app/layout.tsx` comparte navegación y pie de página. |
| API HTTP | `src/app/api/manifests/` para cargue, `src/app/api/manifest-jobs/` para estado, PDF, revisión y worker, `src/app/api/dashboard/` para exportación y `src/app/api/google/` para configuración de Drive. |
| Componentes | `src/components/manifests/` incluye formulario, listado de jobs, estado, revisión y enlaces a los documentos de un PDF. `src/components/dashboard/` incluye filtros y visualización de agregados. |
| Orquestación | `manifest-job.service.ts` gestiona cargues y metadatos. `processing.service.ts` reclama jobs, obtiene el PDF y decide guardar o enviar a revisión. |
| Extracción y reglas | `extraction.service.ts` agrupa páginas y evalúa datos. `src/lib/manifiestos_parser/` contiene el verificador documental y los lectores por variante. `src/lib/manifest-fields.ts` define etiquetas, tipos y obligatoriedad. |
| Revisión y escritura | `review.service.ts` aplica correcciones y guarda la auditoría. `manifest.service.ts` actualiza manifiesto, remesas y relaciones. `stored-extraction.ts` adapta el borrador JSON versionado. |
| Consultas | `dashboard.service.ts` selecciona y agrega los manifiestos filtrados. El CSV mantiene una fila por manifiesto y representa los datos de sus remesas en orden. |
| Adaptadores | `src/lib/storage/` abstrae el almacenamiento. `prisma.ts` crea el cliente de forma perezosa. `pubsub.ts` publica al primer uso. `google-drive.ts` y `google-oauth.ts` implementan el acceso a Drive. |
| Contratos y base | `src/schemas/` y `src/types/` contienen los contratos. `prisma/` guarda el esquema SQL declarativo y el archivo de actualización. `src/generated/prisma/` es el cliente generado. |

Los scripts de diagnóstico de PDF y persistencia se encuentran junto al código de `src/lib/manifiestos_parser/` y `src/services/`. Se ejecutan mediante los comandos del [README](README.md).

## Flujo operativo

1. El endpoint de cargue recibe un archivo en una petición `multipart/form-data`. El tamaño predeterminado es de 4 MiB y el PDF debe contener al menos una página que pase el filtro de manifiesto. El filtro combina la palabra «MANIFIESTO» con al menos tres conceptos de pago entre valor total, retención, neto a pagar, anticipo y saldo.
2. Se calcula el hash del archivo y se crea o reutiliza el `ManifestJob` raíz. En un reintento se reutiliza la ubicación del PDF si ya está registrada. Después de guardar el original, el job queda en `QUEUED`.
3. En modo `sync` se llama a `processManifestJob` con el PDF leído durante el cargue. En modo `pubsub` se publica el ID y el worker HTTP recupera el archivo del proveedor registrado. El reclamo condicional cambia el job a `PROCESSING`, registra el inicio e incrementa `attempts`.
4. `extractManifestsFromPdfData` agrupa páginas por número de manifiesto. Cuando falta el número, puede usar la autorización o el contenido de páginas etiquetadas. Elige el original si está disponible. Los jobs hijos apuntan al raíz mediante `sourceJobId` y registran la página preferida en `firstPage`, con numeración a partir de 1.
5. Cada job guarda `rawText` de sus páginas asociadas, `extractedJson`, la variante y `overallConfidence`. Si hay campos bloqueantes o una validación de negocio requiere intervención, conserva el borrador y pasa a `REVIEW_REQUIRED`. Los fallos de almacenamiento o procesamiento se muestran como `ERROR`.
6. El guardado automático y la aprobación manual convergen en `persistManifest`. La transacción escribe el registro definitivo y su carga, actualiza el registro de procesamiento y vincula el job al manifiesto con estado `COMPLETED`.

### Estados y recuperación

| Estado del job | Comportamiento |
| --- | --- |
| `UPLOADED` | Cargue registrado. El flujo prepara el archivo y permite reintentar. |
| `QUEUED` | Archivo almacenado, listo para reclamo. Un nuevo cargue del mismo PDF puede reintentarlo en modo síncrono. |
| `PROCESSING` | Intento en curso. Un job con inicio de más de 5 minutos puede ser reclamado de nuevo. |
| `REVIEW_REQUIRED` | Borrador pendiente. Admite guardar correcciones, aprobar o volver a extraer. |
| `COMPLETED` | Manifiesto vinculado. La reextracción forzada deja disponible el registro anterior hasta una nueva confirmación. |
| `ERROR` | El cargue conserva el mensaje de error y admite reintento. |

Un duplicado vigente devuelve su estado y los documentos conocidos. El worker confirma con HTTP 200 un error ya registrado por el proceso, de modo que el reintento se gestiona desde el cargue y sus estados.

## Reglas de revisión y persistencia

- El umbral de guardado automático es superior a 0.95. La escala de extracción clasifica `0.75–0.95` como `SAVE_FOR_REVIEW` y valores menores a `0.75` como `MANUAL_REVIEW`. El proceso usa los campos bloqueantes y las validaciones de negocio para decidir el estado del job.
- El catálogo distingue campos obligatorios, esperados y opcionales. Un opcional verificable ausente, como SOAT o semirremolque, puede quedar vacío. La autorización es opcional y única cuando se registra. La extracción en una página asociada se marca para confirmación.
- La pantalla muestra los campos observados y permite desplegar el formulario completo. La edición queda con fuente `USER` y confianza 1. La auditoría conserva ruta del campo, valor anterior, valor nuevo y confianza original.
- El número de manifiesto identifica el registro al actualizarlo. Si la autorización nueva está ausente, se mantiene la que ya estaba registrada. En PDF con varios jobs, una autorización de otro manifiesto requiere revisión.
- Cada `Cargo` tiene una posición dentro de su `Manifest`, con clave única `(manifestId, position)`. Las extracciones tabulares actualizan las posiciones de su lista completa. Los borradores antiguos que carecen de lista adicional actualizan la primera posición y conservan las demás.
- Se validan los límites de longitud del número de remesa, el tomador de póliza y el producto transportado antes de escribir. Esto permite identificar el campo a corregir en revisión.
- `ManifestProcessing` conserva la última extracción guardada por manifiesto. El contador de intentos y el historial de correcciones se conservan en el job y en `ManifestFieldCorrection`, respectivamente.

### Entidades

`Manifest` relaciona `Company`, `Driver`, `Vehicle`, `ManifestHolder`, `VehicleHolder` y `PersonOrCompany`. Las partes de la carga se representan con `PersonOrCompany`, tanto en el manifiesto principal como en cada fila de `Cargo`. Un manifiesto puede tener varios `ManifestJob` a lo largo del tiempo. Cada corrección se liga a un job y se enlaza con el manifiesto al confirmarlo. [Esquema de datos](prisma/schema.prisma)

## Configuración por entorno

| Tema | Configuración actual |
| --- | --- |
| Conexión | `DATABASE_URL` se lee desde `.env.local` o `.env`. `DATABASE_POOL_MAX` vale 2 por defecto. |
| PDF | `db` en PostgreSQL es el proveedor predeterminado. `local` escribe en el directorio configurado. `drive` usa OAuth o cuenta de servicio según la configuración de Google. |
| Procesamiento | `sync` es el modo predeterminado. `pubsub` requiere proyecto, topic, credenciales, suscripción push y `WORKER_SECRET`. El receptor implementado es una ruta de la propia aplicación Next.js. |
| Límites | `MAX_UPLOAD_MB` vale 4 por defecto. Las rutas de cargue, worker y reintento declaran `maxDuration=26`. La plataforma de despliegue determina el límite efectivo. |
| Actualización de esquema | Usa `db:push` para una base nueva. Para una base con el esquema anterior a la doble remesa y a los PDF con varios manifiestos, aplica el SQL de actualización junto con el código correspondiente. |

Las variables de Drive y Pub/Sub se completan por entorno. La verificación de esta sesión se centró en el checkout local. Consulta los valores y comandos en el [README](README.md) y en el [SQL de actualización](prisma/upgrade-pdf-manifests.sql).

## Verificación de este corte

| Comprobación | Resultado |
| --- | --- |
| TypeScript | `npm run typecheck -- --incremental false` pasó. |
| Esquema Prisma | `npm run db:validate` pasó con una URL de prueba. |
| Regresión de tablas RNDC | La prueba sintética confirmó dos remesas con productos, partes y dueño de póliza correctos. |
| Regresión de documentos del PDF | La prueba sintética confirmó que se usa el original de un manifiesto con copia y se conserva otro manifiesto distinto del mismo PDF. |

En la sesión de implementación se probó el caso MF 93637 en una base aislada. La reextracción guardó el manifiesto una sola vez, tomando el original de la página 2, con sus dos remesas. En este corte la cobertura automatizada disponible usa datos sintéticos del repositorio.
