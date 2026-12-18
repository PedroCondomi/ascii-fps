export const SURFACE_TYPE = Object.freeze({
    NONE: 0,
    WALL: 1,
    FLOOR: 2,
    CEILING: 3
});

const EMPTY_CHAR = 32;
const EMPTY_COLOR = 0x101720;

/**
 * Buffer de salida por celda. Conserva profundidad, material y UV para que
 * las futuras texturas ASCII e iluminación puedan añadirse sin rehacer
 * el rasterizador.
 */
export function createAsciiFrameBuffer(width, height) {
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
        throw new Error("Las dimensiones del framebuffer ASCII deben ser enteros positivos.");
    }

    const size = width * height;

    const frame = {
        width,
        height,
        charCodes: new Uint16Array(size),
        colors: new Uint32Array(size),
        depth: new Float32Array(size),
        materialIds: new Uint16Array(size),
        surfaceIds: new Uint32Array(size),
        surfaceTypes: new Uint8Array(size),
        u: new Float32Array(size),
        v: new Float32Array(size),

        clear() {
            this.charCodes.fill(EMPTY_CHAR);
            this.colors.fill(EMPTY_COLOR);
            this.depth.fill(Infinity);
            this.materialIds.fill(0);
            this.surfaceIds.fill(0);
            this.surfaceTypes.fill(SURFACE_TYPE.NONE);
            this.u.fill(0);
            this.v.fill(0);
        },

        writeCell(index, depth, charCode, color, materialId, surfaceType, u = 0, v = 0, surfaceId = 0) {
            if (depth >= this.depth[index]) return false;

            this.depth[index] = depth;
            this.charCodes[index] = charCode;
            this.colors[index] = color;
            this.materialIds[index] = materialId;
            this.surfaceIds[index] = surfaceId;
            this.surfaceTypes[index] = surfaceType;
            this.u[index] = u;
            this.v[index] = v;
            return true;
        }
    };

    frame.clear();
    return frame;
}