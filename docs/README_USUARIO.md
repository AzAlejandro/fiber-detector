# LOCO Detector - Uso rapido

Esta version permite ejecutar LOCO Detector sin instalar Python, Node ni dependencias manualmente.

## Procesar imágenes con el agente

1. Abre **Modo agente → Flujo del agente** con el proyecto activo. Elige una **Imagen guardada** de ese proyecto o selecciona un archivo y pulsa **Cargar imagen**.
   Puedes buscar por partes del nombre o del ID en cualquier orden. Por ejemplo, «12 azul» encuentra «Fibra Ázul 12». Todas las palabras deben coincidir en la misma imagen, aunque unas aparezcan en el nombre y otras en el ID. Puedes ordenar por nombre en ambos sentidos o volver al orden original. Si la imagen elegida queda fuera del filtro, seguirá seleccionada para el pedido hasta que elijas otra. **Limpiar búsqueda** vuelve a mostrar la lista completa.
2. Pulsa **Copiar pedido para el agente** y pégalo en el chat de un cliente con acceso a LOCO. El pedido identifica la imagen guardada y el proyecto para continuar desde esa copia. [Conectar un agente](INSTALAR_ACTUALIZAR.md#conectar-un-agente)
3. Vuelve a **Sigue el proceso** para consultar la evidencia guardada de cada etapa, desde la imagen y su escala hasta las mediciones registradas en Análisis. La lista se actualiza mientras la pestaña está abierta y también muestra la actividad reciente que el agente haya reportado.
4. Pulsa **Abrir** en la etapa que quieras revisar. LOCO abre la vista con el contexto guardado de esa imagen. **Abrir Diámetros** requiere una ejecución guardada y **Abrir Análisis** requiere mediciones registradas.

LOCO no inicia chats ni expone el razonamiento interno del agente. Cargar una imagen la guarda en el proyecto. El procesamiento empieza con el pedido que envías desde el cliente.

También puedes adjuntar archivos en el chat y escribir **«Procésame estas dos imágenes en LOCO»**. Para trabajar en una etapa concreta, pide **«Mide los diámetros de estos círculos»**. Para consultar mediciones existentes, di **«Muéstrame los diámetros»**.

Para repetir una prueba desde cero, indícalo en la petición. Cada subagente procesa su propia copia y entrega sus imágenes para revisión. En la comparación de tokens se distinguen entrada nueva, entrada en caché y salida. El trabajo compartido de coordinación se informa aparte. [Instrucciones del agente](../AGENTS.md)

Al importar una imagen nueva, el agente usa el mismo tamaño de trabajo que Scribble, hasta 900 píxeles en el lado mayor y manteniendo la proporción. El archivo original se conserva. Al reabrir una imagen guardada, LOCO usa las dimensiones que ya tiene en la biblioteca. Para esas imágenes, la vista general del agente puede reducirse a 1024 píxeles y el zoom permite revisar el detalle de la copia guardada. Las marcas y la calibración usan píxeles de esa copia.

## Instalación de escritorio

Para Windows x64 y macOS con Apple Silicon, sigue la [guía de instalación y conexión del agente](INSTALAR_ACTUALIZAR.md).

## Requisitos del paquete Docker v1.0.0

Instala Docker Desktop:

https://www.docker.com/products/docker-desktop/

Despues de instalarlo, abre Docker Desktop y espera a que termine de iniciar.

## Docker en Windows

1. Descomprime `LOCO-detector-v1.0.0-release.zip`.
2. Entra a la carpeta descomprimida.
3. Haz doble click en `iniciar_loco_detector.bat`.
4. Espera a que se abra el navegador.
5. Si no se abre automaticamente, entra a `http://localhost:5178`.

Para cerrar LOCO Detector, haz doble click en `detener_loco_detector.bat`.

## Docker en macOS

1. Descomprime `LOCO-detector-v1.0.0-release.zip`.
2. Entra a la carpeta descomprimida.
3. Si macOS no permite abrir el archivo `.command`, abre Terminal en esa carpeta y ejecuta:

```bash
chmod +x iniciar_loco_detector.command
chmod +x detener_loco_detector.command
```

4. Haz doble click en `iniciar_loco_detector.command`.
5. Espera a que se abra el navegador.
6. Si no se abre automaticamente, entra a `http://localhost:5178`.

Para cerrar LOCO Detector, haz doble click en `detener_loco_detector.command`.

## Como cargar un proyecto

Si recibiste un archivo como `proyecto-exportado-desde-configuracion.zip`, abre LOCO Detector y entra a:

`Configuracion` -> `Exportar e importar`

Luego usa la opcion de importar proyecto.

## Si la interfaz aparece vacia

No significa que Docker haya fallado. Significa que la aplicacion abrio correctamente, pero todavia no has importado un proyecto.
```

## 7. Preparar una release nueva

Abre PowerShell en Windows o Terminal en macOS y entra a la raiz del repositorio.

En Windows:

```powershell
cd "C:\ruta\donde\clonaste\LOCO-detector"
```

En macOS, usa la ruta donde tengas clonado el repo:

```bash
cd ~/Documents/GitHub/LOCO-detector
```

Verifica que Docker Desktop este abierto:

```bash
docker info
```

Prueba que la app funciona desde el compose de desarrollo:

```bash
docker compose up --build -d
```

Abre:

```text
http://localhost:5178
```

Verifica que la interfaz abre y que puedes entrar a `Configuracion`. Luego detiene:

```bash
docker compose down
```

Construye las imagenes limpias:

```bash
docker compose build
```

Confirma que existen:

```bash
docker images
```

Debes ver algo equivalente a:

```text
loco-detector-backend    latest
loco-detector-frontend   latest
```
