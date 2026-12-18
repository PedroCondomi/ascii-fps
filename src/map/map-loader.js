import { MAP_FORMAT_VERSION, REQUIRED_MAP_COLLECTIONS } from "../core/constants.js";

/**
 * Descarga y parsea un mapa JSON.
 * La validación profunda de referencias y geometría se implementará después.
 */
export async function loadMap(url) {
    const response = await fetch(url);

    if (!response.ok) {
        throw new Error(`No se pudo cargar el mapa (${response.status} ${response.statusText}): ${url}`);
    }

    let mapData;
    try {
        mapData = await response.json();
    } catch {
        throw new Error(`El archivo no contiene JSON válido: ${url}`);
    }

    assertMapDocument(mapData);
    return mapData;
}

function assertMapDocument(mapData) {
    if (!mapData || typeof mapData !== "object" || Array.isArray(mapData)) {
        throw new Error("El mapa debe ser un objeto JSON.");
    }

    if (mapData.version !== MAP_FORMAT_VERSION) {
        throw new Error(`Versión no compatible. Esperada: ${MAP_FORMAT_VERSION}; recibida: ${mapData.version}.`);
    }

    if (typeof mapData.name !== "string" || mapData.name.trim() === "") {
        throw new Error("El mapa debe tener un nombre no vacío.");
    }

    for (const collectionName of REQUIRED_MAP_COLLECTIONS) {
        if (!Array.isArray(mapData[collectionName])) {
            throw new Error(`La propiedad "${collectionName}" debe existir y ser un array.`);
        }
    }
}
