# Trivial de Conocimientos · Online

Versión web estática e independiente del Trivial con **3 bancos seleccionables** (sin fotos), lista para jugar desde el móvil o PC en solitario o con amigos en tiempo real.

**Enlace público:** https://aritzabizkaia.github.io/trivial-conocimientos/

## 3 bancos de preguntas
- **📘 Mis Apuntes (600 preguntas):** 6 categorías de cultura general (Astronomía, Biología/Cuerpo/Nutrición, Ciencia, Tierra/Geografía, Historia/Arte/Religiones y Sociedad/Mente/Lenguaje).
- **🔬 +600 Ciencia Extra (1.200 preguntas):** añade automáticamente 600 preguntas adicionales de divulgación científica (astrofísica, física, química, tecnología, genética, medicina, geología, clima, historia de la ciencia y matemáticas/cognición).
- **⚡ Trabajo · Eléctrica (360 preguntas):** 6 categorías técnicas sobre relés y funciones ANSI, subestaciones y aparamenta, transformadores/TI/TT, bobinas/condensadores/circuitos, redes/faltas/puesta a tierra y ensayos/IEC 61850/seguridad.

## Modos de juego
- **⚡ Simultáneo (tipo Kahoot):** salas de hasta 6 jugadores con código o enlace directo, cuenta atrás opcional y puntuación por rapidez.
- **🧀 Por turnos (Quesitos):** rueda SVG de 6 categorías; 2 aciertos en cada una para conseguir el quesito y conservar el turno.
- **🎯 Solo:** partida rápida configurable y modo quesitos con progreso guardado en el navegador (`localStorage`).

## Arquitectura
- 100 % estático (HTML/CSS/JS + JSON de preguntas cargados bajo demanda).
- Sincronización en tiempo real mediante MQTT sobre WebSocket seguro (WSS), con reconexión automática y selección de broker de respaldo (`broker.emqx.io`, `broker.hivemq.com`, `test.mosquitto.org`).
- Sin servidores propios ni datos privados.
