# Trivial de Conocimientos · Online

Versión web estática e independiente del Trivial de **600 preguntas** (sin fotos, 6 categorías, 14 temas), lista para jugar desde el móvil o PC en solitario o con amigos en tiempo real.

**Enlace público:** https://aritzabizkaia.github.io/trivial-conocimientos/

## Modos de juego
- **⚡ Simultáneo (tipo Kahoot):** salas de hasta 6 jugadores con código o enlace directo, cuenta atrás opcional y puntuación por rapidez.
- **🧀 Por turnos (Quesitos):** rueda SVG de 6 categorías; 2 aciertos en cada una para conseguir el quesito y conservar el turno.
- **🎯 Solo:** partida rápida configurable y modo quesitos con progreso guardado en el navegador (`localStorage`).

## Arquitectura
- 100 % estático (HTML/CSS/JS + JSON de preguntas).
- Sincronización en tiempo real mediante MQTT sobre WebSocket seguro (WSS), con reconexión automática y selección de broker de respaldo (`broker.emqx.io`, `broker.hivemq.com`, `test.mosquitto.org`).
- Sin servidores propios ni datos privados.
