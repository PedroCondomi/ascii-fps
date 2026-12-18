/**
 * Presenta el framebuffer como una terminal ASCII.
 * Canvas se usa exclusivamente para dibujar glifos y colores, no geometría.
 */
export function createAsciiCanvasOutput(canvas, options = {}) {
    if (!(canvas instanceof HTMLCanvasElement)) {
        throw new Error("Se necesita un elemento canvas para la salida ASCII.");
    }

    const columns = options.columns ?? 120;
    const rows = options.rows ?? 42;
    const fontSize = options.fontSize ?? 14;
    const fontFamily = options.fontFamily ?? "'Courier New', monospace";
    const lineHeight = options.lineHeight ?? Math.ceil(fontSize * 1.25);

    const context = canvas.getContext("2d", {
        alpha: false,
        desynchronized: true
    });

    if (!context) {
        throw new Error("No se pudo crear el contexto 2D para la salida ASCII.");
    }

    context.font = `${fontSize}px ${fontFamily}`;
    context.textBaseline = "top";
    context.textAlign = "left";

    const cellWidth = context.measureText("M").width;
    const cellHeight = lineHeight;

    canvas.width = Math.ceil(columns * cellWidth);
    canvas.height = rows * cellHeight;
    canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;

    context.font = `${fontSize}px ${fontFamily}`;
    context.textBaseline = "top";
    context.textAlign = "left";

    const colorCache = new Map();

    function colorToCss(color) {
        let css = colorCache.get(color);
        if (css) return css;

        css = `#${(color & 0xFFFFFF).toString(16).padStart(6, "0")}`;
        colorCache.set(color, css);
        return css;
    }

    function draw(frame) {
        if (frame.width !== columns || frame.height !== rows) {
            throw new Error("El framebuffer no coincide con las dimensiones de la salida ASCII.");
        }

        context.fillStyle = "#101720";
        context.fillRect(0, 0, canvas.width, canvas.height);

        const { charCodes, colors } = frame;

        for (let y = 0; y < rows; y++) {
            const rowOffset = y * columns;
            let x = 0;

            while (x < columns) {
                const firstIndex = rowOffset + x;
                const firstChar = charCodes[firstIndex];

                if (firstChar === 32) {
                    x++;
                    continue;
                }

                const color = colors[firstIndex];
                const startX = x;
                let text = "";

                while (x < columns) {
                    const index = rowOffset + x;
                    if (colors[index] !== color || charCodes[index] === 32) break;
                    text += String.fromCharCode(charCodes[index]);
                    x++;
                }

                if (text.length === 0) {
                    x++;
                    continue;
                }

                context.fillStyle = colorToCss(color);
                context.fillText(text, startX * cellWidth, y * cellHeight);
            }
        }
    }

    return {
        columns,
        rows,
        cellWidth,
        cellHeight,
        aspectRatio: cellWidth / cellHeight,
        draw
    };
}
