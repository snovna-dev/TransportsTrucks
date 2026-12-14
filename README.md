# TransportsTrucks

Aplicación web para cargar manifiestos electrónicos de carga del RNDC colombiano en PDF, extraer sus datos y guardarlos en PostgreSQL. Permite revisar campos dudosos frente al archivo original, consultar manifiestos y exportar los datos del dashboard a CSV.

Un PDF puede contener varios manifiestos. El sistema agrupa las hojas «ORIGINAL» y «COPIA» del mismo documento, da prioridad al original y procesa cada manifiesto distinto por separado. Los lectores de tablas RNDC y OPL registran todas las remesas que identifican.

## Arquitectura

![Arquitectura de TransportsTrucks. Flujo desde el cargue del PDF y su almacenamiento hasta la extracción, la revisión, PostgreSQL y la consulta. Incluye el mapa de carpetas del repositorio.](docs/arquitectura.png)

La interfaz y la API comparten un proyecto Next.js 16.3 con App Router, React 19, TypeScript 5.9 y Tailwind CSS 4. Las pantallas de consulta leen los datos en el servidor y los formularios llaman a las rutas HTTP. Prisma 7.10 y `@prisma/adapter-pg` conectan a PostgreSQL. `unpdf` reconstruye el texto por página y Zod valida la estructura de los datos extraídos. El pie de página muestra la versión de `package.json`.

### Cómo viajan los datos

1. **Entrada.** `POST /api/manifests/upload` recibe un PDF digital en el campo `file`. Verifica su tamaño, la firma `%PDF-` y que al menos una página contenga «MANIFIESTO» y tres conceptos de pago. El límite de la app es de 4 MiB por defecto.
2. **Registro del cargue.** El hash SHA-256 identifica el PDF y permite recuperar un cargue previo. El primer `ManifestJob` conserva la referencia al archivo. Cuando el PDF trae otros manifiestos, cada uno tiene un job que comparte ese origen y registra la página que se usó para extraerlo.
3. **Procesamiento.** En modo `sync` se ejecuta en la misma petición. En modo `pubsub` se publica el `jobId` y una suscripción push invoca `POST /api/manifest-jobs/worker` en la misma aplicación. Ambos modos usan `processManifestJob`.
4. **Extracción.** El lector organiza el texto por coordenadas, detecta la variante y agrupa las páginas por identidad. Valida cada extracción con Zod y guarda texto, datos estructurados y confianza en el job antes de decidir el destino del manifiesto.
5. **Guardado o revisión.** Una extracción sin campos bloqueantes puede guardarse automáticamente. Si la extracción requiere revisión, el job queda en `REVIEW_REQUIRED` y el usuario puede guardar un borrador o confirmar el manifiesto. La persistencia definitiva crea o actualiza el manifiesto, sus remesas y sus entidades relacionadas en una transacción.
6. **Consulta.** Las pantallas de listado, detalle y dashboard leen PostgreSQL. El PDF original se sirve desde un endpoint de la aplicación y el CSV usa los filtros del dashboard.

### Pantallas

| Ruta | Funcionalidad |
| --- | --- |
| `/` | Redirige al listado de manifiestos. |
| `/manifests/upload` | Carga un PDF y presenta el estado y los enlaces de sus manifiestos. |
| `/manifests` | Lista cargues pendientes y manifiestos guardados. Busca por número, autorización, placa, conductor, origen o destino. |
| `/manifests/[id]` | Muestra el viaje, las partes, los valores, las remesas, las correcciones y los cargues asociados. |
| `/manifests/review` | Lista cargues pendientes de revisión y cargues con error. |
| `/manifests/review/[jobId]` | Muestra el PDF en la página correspondiente y un formulario para corregir, guardar borrador, aprobar o volver a extraer. |
| `/dashboard` | Muestra indicadores de viajes y pagos, carga en kilogramos, evolución mensual y agrupaciones por empresa, ruta, placa y conductor. Filtra por fechas de expedición, empresa, placa y conductor. |

### Formatos y revisión

| Variante | Lectura |
| --- | --- |
| `TANQUES` | Parser de texto por secciones y etiquetas para el formato de Tanques del Nordeste. |
| `OPL` | Lee encabezados y celdas alineados por coordenadas. Separa las filas de carga. |
| `RNDC_B` | Lee tablas tabulares como las de Quick Help y LOEXA, con valores ubicados debajo de sus encabezados. Separa las remesas y sus partes. |
| `PACAR` | Combina el parser de Transportes Pacar con el lector `RNDC_B` cuando reconoce la misma estructura de tabla. |
| `DESCONOCIDO` | Usa el parser general y limita la confianza al 90 % para pasar por revisión. |

Cada campo conserva su valor, confianza, origen y etiqueta detectada. La confianza global es el mínimo entre los campos obligatorios, los esperados y los opcionales verificables que tienen valor. El catálogo define cuáles debe confirmar el usuario. [Reglas de campos](src/lib/manifest-fields.ts)

- `MUST_HAVE` exige los datos básicos de la empresa y del conductor, número y fecha del manifiesto, placa y número de cada remesa detectada.
- `EXPECTED` pasa a revisión cuando falta o su confianza es de 95 % o menos. El revisor puede confirmar que el campo quede vacío.
- `OPTIONAL_CHECKED` pasa a revisión si aparece con baja confianza. `OPTIONAL` puede generar un aviso informativo.
- La autorización puede quedar vacía. Cuando se encuentra en otra página del mismo documento, se marca con confianza del 90 % para confirmarla.
- La revisión muestra primero los campos marcados y permite abrir todos los demás. Los valores editados se registran con fuente `USER`, conservando el valor previo y su confianza.

### Persistencia

| Modelo | Responsabilidad |
| --- | --- |
| `ManifestJob` | Estado del cargue, origen del PDF, página, intentos, errores y borrador extraído. Cada job puede enlazarse con un manifiesto guardado. |
| `Manifest` | Registro del viaje, autorización, fechas, partes, valores y enlace al PDF original. |
| `Cargo` | Remesas en relación 1:N con el manifiesto. Cada fila tiene una posición, sus datos de carga y sus propias partes y tomador de póliza. |
| `ManifestProcessing` | Resultado del último procesamiento guardado de cada manifiesto, con texto, extracción y confianza. |
| `ManifestFieldCorrection` | Auditoría de campos modificados durante la revisión. |

La transacción reutiliza o actualiza empresas, conductores, vehículos, titulares, tenedores y partes de la carga. Un nuevo PDF puede actualizar un manifiesto existente con el mismo número. La autorización, cuando existe, es única. [Esquema Prisma](prisma/schema.prisma)

## Puesta en marcha

Usa Node.js 22.12 o posterior en la rama 22 y una base PostgreSQL accesible. Las comprobaciones se ejecutaron con Node.js 22.20.0. Ejecuta estos comandos en PowerShell desde la raíz del proyecto.

```powershell
npm ci
Copy-Item .env.example .env.local
```

Configura `DATABASE_URL` en `.env.local`. Esta combinación activa el flujo predeterminado.

```dotenv
DATABASE_URL="postgresql://usuario:clave@host:5432/base"
PROCESSING_MODE="sync"
STORAGE_PROVIDER="db"
MAX_UPLOAD_MB="4"
```

Para una base nueva, crea el esquema, genera el cliente e inicia la aplicación.

```powershell
npm run db:push
npm run db:generate
npm run dev
```

La pantalla de entrada en desarrollo es `http://localhost:3000/manifests`.

### Actualizar una base existente

Para una instalación con el esquema anterior al soporte de varias remesas y varios manifiestos por PDF, ejecuta el SQL de actualización como parte del despliegue del código nuevo. Asigna a las remesas existentes la posición inicial, copia sus partes y permite nuevas posiciones por manifiesto. También agrega la referencia al job origen y la página de cada documento.

```powershell
npx prisma db execute --file prisma/upgrade-pdf-manifests.sql
npm run db:generate
```

Verifica que `DATABASE_URL` apunte al entorno que vas a actualizar. El flujo documentado para Clever Cloud usa `db:push` para bases nuevas y SQL explícito para esta actualización. [SQL de actualización](prisma/upgrade-pdf-manifests.sql)

### Almacenamiento y modos de procesamiento

| Ajuste | Uso |
| --- | --- |
| `STORAGE_PROVIDER=db` | Predeterminado. Guarda los bytes del PDF en PostgreSQL, en el job raíz. |
| `STORAGE_PROVIDER=local` | Guarda el archivo en `STORAGE_LOCAL_DIR`, cuyo valor predeterminado es `storage/manifests`. Úsalo con un disco persistente. |
| `STORAGE_PROVIDER=drive` | Usa la carpeta indicada por `GOOGLE_DRIVE_FOLDER_ID`. Prioriza OAuth 2.0 y admite la configuración de cuenta de servicio para una unidad compartida. |
| `PROCESSING_MODE=sync` | Predeterminado. Procesa durante la petición de cargue. |
| `PROCESSING_MODE=pubsub` | Publica en `PUBSUB_MANIFEST_TOPIC` dentro de `GOOGLE_CLOUD_PROJECT_ID`. Requiere credenciales de Google para el publicador, una suscripción push y `WORKER_SECRET` para el endpoint receptor. |
| `MAX_UPLOAD_MB` y `DATABASE_POOL_MAX` | Límite del PDF y máximo de conexiones del pool por instancia. Por defecto valen 4 y 2, respectivamente. |

Para **Drive con OAuth**, configura `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` y `GOOGLE_OAUTH_REDIRECT_URI`. Registra el callback `/api/google/drive/callback` con la URL del entorno. Mientras `GOOGLE_OAUTH_SETUP_ENABLED=true`, la ruta `/api/google/drive/authorize` inicia el consentimiento. Guarda el token devuelto en `GOOGLE_OAUTH_REFRESH_TOKEN` y vuelve a colocar `GOOGLE_OAUTH_SETUP_ENABLED=false`. La alternativa con cuenta de servicio usa `GOOGLE_SERVICE_ACCOUNT_EMAIL` y `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`.

El despliegue acordado es Netlify, con PostgreSQL en Clever Cloud como base de referencia. Configura las variables con los valores del entorno. Para alojamientos con disco efímero, elige `db` o `drive`.

## API

| Método y ruta | Comportamiento |
| --- | --- |
| `POST /api/manifests/upload` | Recibe `multipart/form-data` con `file`. Devuelve el cargue y sus documentos en modo síncrono, o HTTP 202 al encolarlo con Pub/Sub. |
| `GET /api/manifest-jobs` | Lista cargues. Acepta `status=REVIEW_REQUIRED,ERROR`. |
| `GET /api/manifest-jobs/[id]` | Devuelve el estado, el borrador extraído y la evaluación de revisión. |
| `GET /api/manifest-jobs/[id]/pdf` | Sirve el PDF original asociado al job. |
| `PATCH /api/manifest-jobs/[id]/review` | Guarda un borrador. Recibe `{ "values": { "manifest.authorizationNumber": "123" } }` como ejemplo. |
| `POST /api/manifest-jobs/[id]/complete` | Aplica los valores de revisión y confirma el manifiesto. |
| `POST /api/manifest-jobs/[id]/process` | Reintenta el proceso. Con `?force=1` también vuelve a extraer un job en revisión o completado. |
| `POST /api/manifest-jobs/worker` | Recibe el mensaje push de Pub/Sub. Valida `WORKER_SECRET` mediante el parámetro `token` o la cabecera `Authorization`. |
| `GET /api/dashboard/export` | Descarga el CSV con los filtros `desde`, `hasta`, `empresa`, `placa` y `conductor`. |
| `GET /api/google/drive/authorize` y `GET /api/google/drive/callback` | Configuran OAuth de Drive cuando el modo de configuración está habilitado. |

## Estructura del repositorio

| Carpeta | Contenido |
| --- | --- |
| `src/app/` | Páginas, navegación global, estilos base y rutas del App Router. En `src/app/api/` están los endpoints HTTP. |
| `src/components/` | Formularios, revisión, tablas, estados y gráficos del dashboard. |
| `src/services/` | Orquestación de jobs, extracción, reglas de revisión, persistencia y consultas de reportes. |
| `src/lib/` | Prisma, Google Drive, Pub/Sub, utilidades y catálogo de campos. `manifiestos_parser/` contiene los lectores PDF y `storage/` los proveedores de archivo. |
| `src/schemas/` y `src/types/` | Validación Zod, umbrales de confianza y contratos TypeScript. |
| `src/generated/prisma/` | Cliente generado a partir del esquema Prisma. |
| `prisma/` | Esquema de datos y SQL de actualización. |
| `docs/` | Imagen de arquitectura. |

## Comprobaciones

```powershell
npm run typecheck
npm run db:validate
node --import tsx --test src/lib/manifiestos_parser/template-parsers.test.ts src/services/extraction.service.test.ts
npm run test:extraction -- "C:\ruta\manifiesto.pdf"
```

`test:pdf` inspecciona el texto y las secciones. `test:parser:variants` recibe varios archivos y comprueba campos del formulario inicial. `test:extraction` muestra la evaluación del primer manifiesto identificado. `test:manifest-job`, `test:manifest-service` y `test:processing` escriben en la base configurada y se deben ejecutar contra una base de prueba. Cada comando de diagnóstico con PDF recibe su ruta como argumento.

Consulta el [contexto de sesión](CONTEXTO_SESION.md) para las decisiones operativas, estados y verificaciones del repositorio.
