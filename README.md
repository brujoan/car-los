# car-los · REINICIO 0.1 (web + Wi-Fi)

**Proyecto nuevo; no es una continuación de v1.0(9).**

Objetivo final: recuperar la estética tipo Google V9 (mapa 3D oscuro, ruta roja, HUD y flecha fija en x120/y154), 240×240, 5 Hz de mapa y TFT fluida. Cambios del aspecto y de la lógica web **sin recompilar una IPA**. El ESP32 recibe imágenes por **Wi-Fi** en lugar de BLE.

## Qué contiene el primer commit

| Carpeta | Función |
| --- | --- |
| `web/` | Simulador MapLibre, rutas de prueba, GPS simulado, HUD, 240×240 exactos, cuantización de 16 colores, envío Wi-Fi y métricas. |
| `web/src/protocol.js` | PackBits 4bpp, CRC32, tramas, secuencias y ACK; compartido por los tests. |
| `firmware/` | Receptor ESP32 Wi-Fi por WebSocket, frame buffer, control de paquetes, dibujo en TFT GC9A01 y flecha local. |
| `ios/` | **Única** app iPhone: puente Core Location → ESP32 con HTTP local durante navegación activa. No contiene mapas, Google Maps ni BLE. |
| `.github/workflows/` | Tests web/firmware, sitio estático y compilación puntual de IPA GPS. |

## Primera prueba web — sin Xcode

1. Abre Terminal en `web/` y ejecuta `python3 -m http.server 5173`.
2. En un navegador visita `http://localhost:5173`.
3. Aparece un mapa circular 240×240 con la paleta real de 4 bits que recibirá la pantalla (no una imagen a todo color).
4. Pulsa **Reproducir trayecto**. Ajusta zoom/perspectiva/velocidad, recorre la línea de tiempo o calcula una ruta con coordenadas `latitud,longitud`.
5. Ejecuta las pruebas con `cd web && npm test`. No requiere instalación de dependencias JS: MapLibre está fijado en CDN versión 5.14.0.

Los mapas usan OpenFreeMap/OpenStreetMap. Necesitan internet; la API de OSRM para rutas es una instancia **solo de demostración**, no una API comercial garantizada. Las líneas rojas, el HUD y las etiquetas buscan la estética V9, no son Google Maps ni su cartografía.

## Primera prueba de hardware (ESP32-WROOM + GC9A01)

1. Instala PlatformIO en VS Code o deja que GitHub Actions compile `firmware/`.
2. Copia `firmware/include/secrets.example.h` a `firmware/include/secrets.h`.
3. Pon `CARLOS_WIFI_SSID`, `CARLOS_WIFI_PASSWORD` y un `CARLOS_DEVICE_PIN` **largo y aleatorio**, idéntico al de la web y de la app iOS.
4. El parámetro `CARLOS_WEB_URL` es la URL pública donde publicas `web/`, **sin barra final**. El valor de ejemplo es GitHub Pages. Si usas Vercel, cámbialo por el dominio propio antes de grabar el firmware por primera vez.
5. Sube el firmware al ESP32. Pines mantenidos: CS=5, DC=27, RST=4, SCK=18, MOSI=23. SPI=40 MHz.
6. Comprueba en el monitor serie la IP local y abre **`http://IP-DEL-ESP32/app`** desde un PC conectado a la **misma red Wi-Fi**. Es una página local HTTP que carga el **código web actualizado** desde el servidor público, para que `ws://IP:81` no quede bloqueado por contenido mixto.
7. Introduce la IP del ESP32 y el PIN, pulsa **Conectar** e inicia la simulación. La pantalla debería recibir paquetes y el navegador indicará ACK.

> Si tu GitHub Pages no admite publicar repositorios privados, usa el deploy de Vercel con **directorio raíz `web`**, que incluye cabeceras CORS mediante `vercel.json`. El ESP32 requiere que la URL pública responda al menos a `index.html`, `style.css` y `src/main.js`.

**El ESP32 necesita acceso a internet para cargar la web remota; si falla Wi-Fi STA, activa un AP de emergencia para diagnóstico que NO incluye los mapas remotos.** No es todavía un sistema de navegación offline/autónomo. No accedas al ESP32 mediante el modo local desde redes no confiables: el WS/HTTP local no usa TLS y el PIN viajaría dentro de tu LAN.

## Puente GPS iPhone (solo cuando el hardware funcione)

- GitHub Actions → **Build minimal iPhone GPS bridge (unsigned IPA)**, o genera Xcode una sola vez con `cd ios && xcodegen generate`.
- Instala la IPA unsigned con el mecanismo de firma de SideStore que ya utilizas.
- Entra la IP del ESP32 + PIN; pulsa *Iniciar navegación y GPS* **antes de bloquear el iPhone**.
- Requiere permiso de ubicación y actualización en segundo plano, además de permiso de red local. El puente envía solo latitud, longitud, rumbo y velocidad a la placa (no datos personales a un servidor externo).
- iOS sigue decidiendo cuándo ejecutar la app. **No se garantizan 5 posiciones por segundo bloqueado**, ni el envío continuo tras un Force Quit, pérdida de Wi-Fi o suspensión.
- El GPS del navegador sirve para pruebas con pantalla encendida, no para resolver segundo plano.

## Limitación estructural importante — todavía pendiente

**El prototipo 0.1 no resuelve el mapa en segundo plano si el único navegador que renderiza el mapa está en el propio iPhone bloqueado.**

El ESP32 recibe y muestra fotogramas, pero la web necesita un navegador **activo** para generar esos fotogramas. Si cierras el portátil y bloqueas Safari, el envío se detiene aunque el puente iOS siga aportando GPS.

Para cumplir el objetivo final sin otro dispositivo encendido, la **siguiente fase imprescindible** es trasladar el renderizador web a un servicio **siempre activo** (por ejemplo, un navegador headless en un VPS con relay WSS al ESP32), o renderizar directamente en el ESP32 desde cartografía local/servidor. No sirve confiar en una página web del iPhone ejecutándose bloqueada. Esto se probará antes de llamar a car-los estable.

## Qué queda por probar

- Compilación real PlatformIO y funcionamiento físico de pantalla/Wi-Fi (no disponibles en el contenedor de esta sesión).
- Sitio remoto servido con cabeceras CORS, URL local de ESP32, bloqueo del navegador y reconexión.
- Precisión visual respecto a la antigua V9; mapas OpenStreetMap nunca serán idénticos píxel a píxel a Google Maps.
- Rendimiento de 5 Hz con imágenes reales, consumo de RAM, rendimiento SPI, GPS de iOS en segundo plano.
- Rutas de producción y tráfico: la API demo de OSRM no es solución final.

## Subir este código al repositorio GitHub nuevo

Si tu repo está recién creado, usa un clon **nuevo** de `brujoan/car-los`. No hagas `git merge --allow-unrelated-histories` ni recuperes commits del repositorio borrado.

```bash
git clone https://github.com/brujoan/car-los.git
cd car-los
# Copiar aquí el CONTENIDO de este paquete (web/, firmware/, ios/, ...)
git add .
git commit -m "car-los: fresh web + ESP32 Wi-Fi foundation"
git push origin main
```

GitHub Pages en repositorios privados puede requerir un plan compatible. Si vas a usar Vercel, crea un proyecto estático desde GitHub, configura **Root Directory = `web`**, Framework Preset = Other, y despliega. **No hagas público el proyecto solo para forzar Pages** si añadiste archivos con claves.

## Seguridad

- Nunca versionar `firmware/include/secrets.h` ni claves privadas.
- Usa un PIN largo y una Wi-Fi propia de confianza. El protocolo local es sin cifrar; para conectividad remota utiliza HTTPS/WSS con autenticación y validación de certificados.
- El usuario es responsable de revisar el rendimiento y rutas; no usar como única navegación mientras se conduce.

© OpenStreetMap contributors (ODbL 1.0). Map rendering by MapLibre/OpenFreeMap; verify provider usage conditions.