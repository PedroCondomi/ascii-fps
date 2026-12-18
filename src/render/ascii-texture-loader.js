import { prepareAsciiTexture } from "./ascii-textures.js";

/**
 * Descarga una sola copia de cada recurso referido por los materiales y lo
 * convierte a buffers tipados antes de iniciar el loop de renderizado.
 */
export async function loadAsciiTextures(materials, basePath = "./assets/textures") {
    const textureIds = [...new Set(materials.map(material => material.texture))];
    const entries = await Promise.all(textureIds.map(async textureId => {
        const url = `${basePath}/${encodeURIComponent(textureId)}.json`;
        let response;
        try {
            response = await fetch(url);
        } catch (error) {
            throw new Error(`No se pudo cargar la textura "${textureId}": ${error.message}`);
        }
        if (!response.ok) {
            throw new Error(`No se pudo cargar la textura "${textureId}" (${response.status} ${response.statusText}): ${url}`);
        }

        let source;
        try {
            source = await response.json();
        } catch {
            throw new Error(`El recurso de textura "${textureId}" no contiene JSON válido.`);
        }
        if (source.version !== 1) {
            throw new Error(`La textura "${textureId}" usa una versión no compatible: ${source.version}.`);
        }
        return [textureId, prepareAsciiTexture(source, textureId)];
    }));

    return new Map(entries);
}
