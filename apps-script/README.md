# Sincronización planilla de Drive ⇄ tablero

`SincronizarTablero.gs` es un Apps Script que se pega **dentro de la planilla** de Google Sheets. Una vez por día lee la primera hoja (por nombre de encabezado), la mezcla con `data.json` y lo sube a GitHub.

## Pasos (una sola vez, desde la compu)
1. Abrir la planilla → **Extensiones → Apps Script**. Borrar lo que haya y pegar el contenido de `SincronizarTablero.gs`. Guardar.
2. Crear el token en GitHub: Settings → Developer settings → Fine-grained tokens → Only select repositories → `Tablero-Negociaciones` → Permissions → Contents: **Read and write** → vencimiento ~90 días.
3. En Apps Script: **Configuración del proyecto** (engranaje) → **Propiedades del script** → Agregar: nombre `GH_TOKEN`, valor = el token. (Nunca va en el código.)
4. Ejecutar la función **`probar`** (menú de funciones arriba → Ejecutar). Google pide permisos: aceptarlos. Ver el resultado en **Registro de ejecución**: muestra qué cambiaría, sin escribir nada.
5. Si está bien, ejecutar **`sincronizar`** una vez a mano y verificar el tablero.
6. Ejecutar **`activarDisparador`** → queda corriendo todos los días a las ~7 h. Para cortarlo: `borrarDisparadores` o borrar el token en GitHub.

## Reglas
- La planilla manda: se aplican solo las celdas que cambiaste desde la última sincronización.
- Lo que cambió en `data.json` (audios, etc.) vuelve a la planilla.
- Une por columna **ID**. Fila sin ID = operación nueva (el script escribe el ID). Borrar una fila **no** borra la operación.
- Las columnas "solo lectura" se refrescan solas. Lo que escribas en **NOVEDAD REUNIÓN** pasa al seguimiento y la celda se limpia.
- Hoja oculta `_snapshot`: guarda el estado de la última sincronización. No tocarla.
