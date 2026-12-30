# car-los · Web/Wi-Fi 0.2

Proyecto limpio: navegador web + ESP32 WROOM + TFT GC9A01 240×240, con puente GPS nativo mínimo en el iPhone. Diseño de navegación V9 oscuro, ruta roja y flecha en (120,154).

## Abrir el simulador

**https://car-los.vercel.app** — publicado automáticamente desde `main` por Vercel, raíz `web/`.

La web carga OpenFreeMap Dark y calcula una **ruta real por las calles** antes de dibujar la línea roja o activar «Reproducir trayecto». El motor primario es OSRM y el segundo intento usa Valhalla. Ninguno requiere cuenta ni clave API. Los dos son **servicios comunitarios de demostración**, sin garantía de disponibilidad ni soporte para usos intensivos/comerciales. La línea recta ficticia entre coordenadas fue eliminada.

Cuatro recorridos para probar:
- Poble-sec → Plaça Catalunya;
- Barceloneta → Port Olímpic;
- Plaça Espanya → Sants;
- Sagrada Família → Arc de Triomf.

También se pueden introducir origen y destino en formato `latitud,longitud`. El coche del simulador se desplaza sobre la polilínea del motor de rutas, no interpolando entre origen y destino. Hay indicaciones de giro, GPS ajustado a calles y recálculo ante desvíos persistentes. Se conserva la interfaz para ajustar zoom, perspectiva y velocidad.

El botón «Mostrar colores reales de la TFT» muestra la captura cuantizada a 16 colores. Normalmente se presenta el mapa MapLibre con su HUD sin taparlo con el fotograma comprimido.

## Pruebas que se han realizado

- **24 tests automatizados**: compresión PackBits, CRC32, protocolo WebSocket (paquetes/ACK), parseo OSRM/Valhalla, trayectoria por geometría, GPS en ruta, maniobras, errores y fallback.
- **Chromium, con cartografía y respuestas de rutas simuladas**: la página abre y calcula, reproduce un recorrido, avanza, cambia de ruta y cambia a la paleta TFT sin errores JavaScript.
- **GitHub Actions, rutas reales, 2026-12-30:** [ejecución 52762174533](https://github.com/brujoan/car-los/actions/runs/52762174533) correcta. OSRM devolvió:
  - Poble-sec → Plaça Catalunya: 132 vértices, 2652 m, 10 maniobras.
  - Barceloneta → Port Olímpic: 131 vértices, 2782 m, 8 maniobras.
  - Plaça Espanya → Sants: 164 vértices, 2467 m, 6 maniobras.
  - Sagrada Família → Arc de Triomf: 112 vértices, 2270 m, 8 maniobras.
  Cada ruta comprobó 60 posiciones simuladas sobre **la geometría devuelta por OSRM**, no una comparación independiente con la geometría de edificios.
- Firmware ESP32: se había compilado correctamente en GitHub Actions tras reparar el exceso de DRAM; no se ha probado aún la pantalla física con la nueva web.

En local: `cd web && npm run check && npm test`. La prueba **con Internet real** es opcional: `cd web && npm run test:live`; respeta la cadencia del servicio OSRM. No es necesario ejecutar esta prueba en cada cambio.

**GitHub Actions sigue en modo manual**. No se han vuelto a activar builds automáticos de iOS ni ESP32; Vercel sí despliega la web en cada cambio de `main`.

## Enviar a la pantalla ESP32 por Wi-Fi

1. Crear `firmware/include/secrets.h` a partir de `secrets.example.h`; poner SSID, clave Wi-Fi y un PIN largo aleatorio. **Nunca subir credenciales a GitHub.**
2. Compilar y subir el firmware con PlatformIO. Modelo previsto: ESP32-WROOM-32 y GC9A01. Conexiones: CS=GPIO5, DC=27, RST=4, SCK=18, MOSI=23.
3. En el monitor serie ver la IP local. Desde un equipo en el mismo Wi-Fi abrir **`http://IP-ESP32/app`**. La página local carga el código web actualizado desde Vercel, de forma que `ws://IP-ESP32:81` se permite como conexión del mismo contexto HTTP.
4. Introducir IP del ESP32 y PIN, pulsar «Conectar» y después «Reproducir trayecto». El dispositivo recibe fotogramas 4bpp comprimidos/CRC/ACK y representa la flecha localmente.
5. Confirmar físicamente tamaño del cuadro, fps de recepción, respuesta a los giros y reconexión al cambiar de red.

**La URL pública HTTPS es para el simulador**: un navegador bloquea normalmente WebSockets `ws://` de la LAN desde una página HTTPS. Para probar hardware hay que entrar en la página HTTP alojada por el propio ESP32.

## Puente GPS iPhone

En `ios/` hay un pequeño puente Core Location → ESP32 (sin mapas ni BLE). La IPA se puede generar con el workflow **Build minimal iPhone GPS bridge (unsigned IPA)** ejecutado manualmente y firmar con SideStore.

**Limitación aún no resuelta:** si se bloquea el iPhone con el navegador como único renderizador, el envío de fotogramas puede detenerse. El GPS nativo puede continuar, pero la placa no puede reconstruir automáticamente nuevas imágenes del mapa a partir de ese GPS en esta versión. Esta versión **no está validada como navegador autónomo en segundo plano**, ni sustituye un navegador certificado para conducir.

Las posiciones y rutas dependen de la precisión del GPS y del grafo OpenStreetMap; no hay datos de tráfico en tiempo real. Un servicio comunitario gratuito tampoco puede garantizar siempre rutas ni disponibilidad.

## Seguridad y coste

No necesita registro nuevo ni claves de cartografía. La web y OSRM/Valhalla tienen condiciones de uso y límites de buena convivencia. Vercel Hobby tiene límites de consumo del plan gratis. El protocolo local no cifra el PIN ni los datos sobre Wi-Fi HTTP/WS: emplear solo en una red privada de confianza.

© OpenStreetMap contributors; mapas OpenFreeMap/MapLibre; motores de rutas OSRM/Valhalla.
