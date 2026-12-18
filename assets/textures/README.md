# Formato de texturas ASCII

Cada archivo `<texture-id>.json` contiene una textura ya convertida. El motor no carga imágenes ni genera ASCII durante el juego: descarga este JSON al inicializar el mapa y prepara buffers tipados una sola vez.

## Formato versión 1

```json
{
  "version": 1,
  "width": 8,
  "height": 8,
  "data": [
    "##%%####",
    "########",
    "%%%%####",
    "########",
    "####%%##",
    "########",
    "##%%####",
    "########"
  ]
}
```

- `data`: una fila de caracteres ASCII imprimibles por cada fila de la textura.
- `width` y `height`: dimensiones exactas de la matriz.
- `palette` y `colorData` son opcionales y deben aparecer juntos. `palette` admite hasta 36 colores `#RRGGBB`; cada carácter de `colorData` representa un índice de paleta en base 36 (`0-9`, `a-z`).

## Repetición y coordenadas

Los materiales del mapa referencian el recurso mediante `texture`. `repeatX` y `repeatY` indican cuántas repeticiones de la textura se producen por unidad de mundo. Por ejemplo, `0.5` duplica el tamaño aparente respecto de `1`.

- Paredes: U sigue la longitud del linedef y V la altura desde el suelo del sector, respetando los offsets del sidedef.
- Suelos y techos: U/V proceden de las coordenadas X/Y del mundo. Por eso el patrón permanece fijo al moverse y se alinea entre sectores contiguos.

El formato admite texturas dibujadas manualmente y resultados de un conversor de imágenes. El conversor futuro solo tendrá que exportar este JSON; no será parte del loop del motor.


## Color e iluminación

Las texturas pueden definir `palette` y `colorData` para asignar un color a cada carácter. El índice de cada celda se expresa en base 36 y apunta a una entrada de la paleta. Si ambos campos no existen, el renderer usa un gris neutro; ya no aplica un color global distinto según sea pared, suelo o techo.

La iluminación se configura opcionalmente en el JSON del mapa:

```json
{
  "lighting": {
    "ambient": 0.22,
    "directional": {
      "x": -0.35, "y": -0.45, "z": 0.82,
      "intensity": 0.5,
      "color": "#E4EDFF"
    }
  },
  "lights": [
    {
      "id": "lamp-01",
      "x": 14, "y": 15, "z": 2.5,
      "radius": 7,
      "intensity": 1.5,
      "color": "#FFD08A"
    }
  ]
}
```

- `ambient` define la luz base (0 a 1).
- `directional` define la dirección hacia la fuente direccional, su intensidad y color. Puede ser `null` para desactivarla.
- `lights` contiene hasta 32 luces puntuales con posición 3D, radio, intensidad (0 a 4) y color.
- Las luces puntuales se evalúan por celda visible con atenuación cuadrática y componente difusa según la normal de la superficie. Por ahora no generan sombras.
- Durante la ejecución se pueden reemplazar con `renderer.setLights(nuevasLuces)` o modificar una fuente existente con `renderer.updateLight(indice, luz)`, sin reconstruir el BSP ni las texturas. `updateLight` actualiza la estructura preparada en el lugar, evitando crear un array nuevo en cada frame.
