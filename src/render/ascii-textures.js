/**
 * Texturas ASCII precalculadas. El renderer solo consulta buffers tipados;
 * nunca procesa imágenes ni transforma filas de texto durante el frame.
 */
export function prepareAsciiTexture(source, textureId = "(sin ID)") {
    if (!source || typeof source !== "object" || Array.isArray(source)) {
        throw new Error(`La textura "${textureId}" debe ser un objeto.`);
    }

    const { width, height, data } = source;
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
        throw new Error(`La textura "${textureId}" tiene dimensiones inválidas.`);
    }
    if (!Array.isArray(data) || data.length !== height) {
        throw new Error(`La textura "${textureId}" debe contener ${height} filas.`);
    }

    const charCodes = new Uint16Array(width * height);
    for (let y = 0; y < height; y++) {
        const row = data[y];
        if (typeof row !== "string" || row.length !== width || !isAscii(row)) {
            throw new Error(`La fila ${y} de la textura "${textureId}" debe tener ${width} caracteres ASCII.`);
        }
        for (let x = 0; x < width; x++) {
            charCodes[y * width + x] = row.charCodeAt(x);
        }
    }

    let paletteColors = null;
    let colorIndices = null;
    if (source.palette !== undefined || source.colorData !== undefined) {
        if (!Array.isArray(source.palette) || source.palette.length < 1 || source.palette.length > 36) {
            throw new Error(`La paleta de "${textureId}" debe contener entre 1 y 36 colores.`);
        }
        if (!Array.isArray(source.colorData) || source.colorData.length !== height) {
            throw new Error(`colorData de "${textureId}" debe contener ${height} filas.`);
        }

        paletteColors = new Uint32Array(source.palette.length);
        for (let i = 0; i < source.palette.length; i++) {
            const color = source.palette[i];
            if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) {
                throw new Error(`El color ${i} de la paleta "${textureId}" no es hexadecimal #RRGGBB.`);
            }
            paletteColors[i] = Number.parseInt(color.slice(1), 16);
        }

        colorIndices = new Uint8Array(width * height);
        for (let y = 0; y < height; y++) {
            const row = source.colorData[y];
            if (typeof row !== "string" || row.length !== width) {
                throw new Error(`La fila ${y} de colorData de "${textureId}" debe tener ${width} índices base36.`);
            }
            for (let x = 0; x < width; x++) {
                const index = Number.parseInt(row[x], 36);
                if (!Number.isInteger(index) || index < 0 || index >= paletteColors.length) {
                    throw new Error(`Índice de paleta inválido en (${x}, ${y}) de "${textureId}".`);
                }
                colorIndices[y * width + x] = index;
            }
        }
    }

    return Object.freeze({ width, height, charCodes, paletteColors, colorIndices });
}

/** Devuelve el índice lineal de una muestra, aplicando repetición y wrap. */
export function getAsciiTextureIndex(texture, u, v, repeatX = 1, repeatY = 1) {
    const scaledU = u * repeatX;
    const scaledV = v * repeatY;
    const fractionU = scaledU - Math.floor(scaledU);
    const fractionV = scaledV - Math.floor(scaledV);
    const x = Math.min(texture.width - 1, Math.floor(fractionU * texture.width));
    // V crece hacia arriba en el mundo; las filas de los datos empiezan arriba.
    const y = texture.height - 1 - Math.min(
        texture.height - 1,
        Math.floor(fractionV * texture.height)
    );
    return y * texture.width + x;
}

function isAscii(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code < 32 || code > 126) return false;
    }
    return true;
}
