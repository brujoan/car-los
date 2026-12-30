# car-los 0.8

Navegación GPS para ESP32-WROOM-32, TFT circular GC9A01A de 240 × 240 e iPhone. La ruta se planifica en [car-los](https://car-los.vercel.app) en primer plano o en la página local de la placa para la navegación con el teléfono bloqueado.

## Puesta en marcha

1. Compila el firmware con `pio run -d firmware`. Copia `firmware/include/secrets.example.h` a `firmware/include/secrets.h` e introduce Wi-Fi, PIN privado de al menos 12 caracteres y URL de la web antes de subirlo. No subas tus credenciales a Git. El sketch independiente para Arduino IDE genera un PIN al arrancar.
2. En un Mac con Xcode y XcodeGen, ejecuta `cd ios && xcodegen generate`. Abre CarLosGPSBridge.xcodeproj, selecciona tu equipo y firma la aplicación para el iPhone. Se conserva el flujo de compilación manual de GitHub Actions.
3. Con el teléfono y la placa en la misma red, activa el envío en car-los GPS. Permite ubicación precisa y red local. Abre `http://IP/app`, conecta con el PIN, busca el destino, calcula alternativas y pulsa Iniciar navegación. Espera la confirmación de la placa antes de bloquear el móvil. Mantén la aplicación nativa activa durante el trayecto. Finaliza tanto la navegación como el envío GPS al terminar.

## Datos y límites

- La web pública admite navegación GPS en primer plano. La página local del ESP32 recibe el GPS nativo a través de la placa. La comunicación HTTP y WebSocket local requiere una red de confianza.
- NAV8 transfiere una ruta de hasta 48 KiB, con cabecera, geometría, maniobras y calles cercanas de OpenFreeMap. La web utiliza un paquete local de @mapbox/vector-tile 2.0.4 y pbf 4.0.1. Las licencias están en web/vendor. Al cambiar de ruta se envía un nuevo paquete. Las versiones 0.7 y anteriores de la placa requieren actualización.
- El ESP32 conserva la ruta en RAM, proyecta las posiciones sobre el trazado y dibuja con una flecha fija y animación local de hasta 25 FPS. El monitor serie a 115200 baudios separa la frecuencia de dibujo de la de los mensajes GPS. Tras ocho segundos sin posición válida avisa de la pérdida de GPS. Sin web activa, la placa avisa de los desvíos pero no descarga un nuevo recorrido.
- La capa de puntos GAS y el ajuste para evitar los radios de 20 m son independientes. Los marcadores de 2024 no determinan la autorización de circulación. El tráfico TomTom se obtiene al calcular y la variable TOMTOM_API_KEY se configura solo en Vercel. El SCT es una capa visual de la web. OSRM y Valhalla son servicios públicos sin garantía de disponibilidad.
- Para validar la web ejecuta `cd web && npm run check && npm test`. La prueba de hardware requiere una placa y un iPhone reales. La compilación de iOS requiere Xcode.

© OpenStreetMap contributors · OpenFreeMap · MapLibre · OSRM · Valhalla · TomTom · SCT.
