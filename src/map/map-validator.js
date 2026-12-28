import {
    MAP_FORMAT_VERSION,
    REQUIRED_MAP_COLLECTIONS
} from "../core/constants.js";

/**
 * Valida la estructura, referencias y geometría básica de un mapa.
 * Lanza un Error si encuentra problemas.
 */
export function validateMap(mapData) {
    const errors = [];

    validateDocument(mapData, errors);

    if (errors.length > 0) {
        throw new Error(
            `El mapa contiene errores:\n- ${errors.join("\n- ")}`
        );
    }

    return true;
}

function validateDocument(map, errors) {
    if (!map || typeof map !== "object" || Array.isArray(map)) {
        errors.push("El mapa debe ser un objeto JSON.");
        return;
    }

    if (map.version !== MAP_FORMAT_VERSION) {
        errors.push(
            `Versión incompatible. Esperada: ${MAP_FORMAT_VERSION}; recibida: ${map.version}.`
        );
    }

    if (typeof map.name !== "string" || !map.name.trim()) {
        errors.push("El mapa debe tener un nombre no vacío.");
    }

    for (const collection of REQUIRED_MAP_COLLECTIONS) {
        if (!Array.isArray(map[collection])) {
            errors.push(`La colección "${collection}" debe ser un array.`);
        }
    }

    // No podemos validar referencias si faltan colecciones.
    if (REQUIRED_MAP_COLLECTIONS.some(name => !Array.isArray(map[name]))) {
        return;
    }

    const indexes = createIndexes(map, errors);

    validateVertices(map.vertices, errors);
    validateSectors(map.sectors, indexes, errors);
    validateMaterials(map.materials, errors);
    validateSidedefs(map.sidedefs, indexes, errors);
    validateLines(map.lines, indexes, errors);
    validateEntities(map.entities, errors);
    validateLighting(map, errors);
}

function createIndexes(map, errors) {
    const indexes = {};

    for (const collectionName of REQUIRED_MAP_COLLECTIONS) {
        const collection = map[collectionName];
        const index = new Map();

        collection.forEach((item, position) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) {
                errors.push(
                    `"${collectionName}[${position}]" debe ser un objeto.`
                );
                return;
            }

            if (typeof item.id !== "string" || !item.id.trim()) {
                errors.push(
                    `"${collectionName}[${position}]" debe tener un ID válido.`
                );
                return;
            }

            if (index.has(item.id)) {
                errors.push(
                    `ID duplicado "${item.id}" en la colección "${collectionName}".`
                );
                return;
            }

            index.set(item.id, item);
        });

        indexes[collectionName] = index;
    }

    return indexes;
}

function validateVertices(vertices, errors) {
    for (const vertex of vertices) {
        if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y)) {
            errors.push(`El vértice "${vertex.id}" tiene coordenadas inválidas.`);
        }
    }
}

function validateLighting(map, errors) {
    const lighting = map.lighting;
    if (lighting !== undefined) {
        if (!lighting || typeof lighting !== "object" || Array.isArray(lighting)) {
            errors.push('"lighting" debe ser un objeto.');
        } else {
            if (lighting.ambient !== undefined &&
                (!Number.isFinite(lighting.ambient) || lighting.ambient < 0 || lighting.ambient > 1)) {
                errors.push('lighting.ambient debe estar entre 0 y 1.');
            }
            const directional = lighting.directional;
            if (directional !== undefined && directional !== null) {
                if (![directional.x, directional.y, directional.z, directional.intensity].every(Number.isFinite) ||
                    directional.intensity < 0 || directional.intensity > 4) {
                    errors.push("lighting.directional requiere x, y, z e intensity válidos (0 a 4)." );
                }
                if (directional.color !== undefined &&
                    (typeof directional.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(directional.color))) {
                    errors.push("lighting.directional.color debe usar formato #RRGGBB.");
                }
            }
        }
    }

    if (map.lights !== undefined) {
        if (!Array.isArray(map.lights)) {
            errors.push('"lights" debe ser un array.');
            return;
        }
        if (map.lights.length > 32) {
            errors.push("El mapa admite hasta 32 luces puntuales.");
        }
        for (const [index, light] of map.lights.entries()) {
            if (!light || ![light.x, light.y, light.z, light.radius, light.intensity].every(Number.isFinite) ||
                light.radius <= 0 || light.intensity < 0 || light.intensity > 4) {
                errors.push(`La luz puntual ${index} tiene posición, radio o intensidad inválidos.`);
            }
            if (light?.color !== undefined &&
                (typeof light.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(light.color))) {
                errors.push(`El color de la luz puntual ${index} debe usar formato #RRGGBB.`);
            }
            if (light?.shadows !== undefined && typeof light.shadows !== "boolean") {
                errors.push(`lights[${index}].shadows debe ser booleano (true/false).`);
            }
        }
    }
}

function validateSectors(sectors, indexes, errors) {
    const materials = indexes.materials;

    for (const sector of sectors) {
        if (!Number.isFinite(sector.floorHeight)) {
            errors.push(`El sector "${sector.id}" tiene floorHeight inválido.`);
        }

        if (!Number.isFinite(sector.ceilingHeight)) {
            errors.push(`El sector "${sector.id}" tiene ceilingHeight inválido.`);
        }

        if (
            Number.isFinite(sector.floorHeight) &&
            Number.isFinite(sector.ceilingHeight) &&
            sector.floorHeight >= sector.ceilingHeight
        ) {
            errors.push(
                `El sector "${sector.id}" debe tener el techo por encima del suelo.`
            );
        }

        if (
            !Number.isFinite(sector.lightLevel) ||
            sector.lightLevel < 0 ||
            sector.lightLevel > 1
        ) {
            errors.push(
                `El sector "${sector.id}" debe tener lightLevel entre 0 y 1.`
            );
        }

        validateMaterialReference(
            sector.floorMaterial,
            materials,
            `suelo del sector "${sector.id}"`,
            errors
        );

        validateMaterialReference(
            sector.ceilingMaterial,
            materials,
            `techo del sector "${sector.id}"`,
            errors
        );
    }
}

function validateMaterials(materials, errors) {
    for (const material of materials) {
        if (typeof material.texture !== "string" || !material.texture.trim()) {
            errors.push(
                `El material "${material.id}" debe tener una textura válida.`
            );
        }

        if (!Number.isFinite(material.repeatX) || material.repeatX <= 0) {
            errors.push(`El material "${material.id}" tiene repeatX inválido.`);
        }

        if (!Number.isFinite(material.repeatY) || material.repeatY <= 0) {
            errors.push(`El material "${material.id}" tiene repeatY inválido.`);
        }
    }
}

function validateSidedefs(sidedefs, indexes, errors) {
    const sectors = indexes.sectors;
    const materials = indexes.materials;

    for (const side of sidedefs) {
        if (!sectors.has(side.sector)) {
            errors.push(
                `El sidedef "${side.id}" referencia un sector inexistente: "${side.sector}".`
            );
        }

        for (const property of [
            "upperMaterial",
            "middleMaterial",
            "lowerMaterial"
        ]) {
            validateMaterialReference(
                side[property],
                materials,
                `${property} del sidedef "${side.id}"`,
                errors
            );
        }

        if (!Number.isFinite(side.offsetX)) {
            errors.push(`El sidedef "${side.id}" tiene offsetX inválido.`);
        }

        if (!Number.isFinite(side.offsetY)) {
            errors.push(`El sidedef "${side.id}" tiene offsetY inválido.`);
        }
    }
}

function validateLines(lines, indexes, errors) {
    const vertices = indexes.vertices;
    const sidedefs = indexes.sidedefs;

    for (const line of lines) {
        const start = vertices.get(line.start);
        const end = vertices.get(line.end);

        if (!start) {
            errors.push(
                `La línea "${line.id}" referencia un vértice inicial inexistente: "${line.start}".`
            );
        }

        if (!end) {
            errors.push(
                `La línea "${line.id}" referencia un vértice final inexistente: "${line.end}".`
            );
        }

        if (start && end && start.x === end.x && start.y === end.y) {
            errors.push(`La línea "${line.id}" tiene longitud cero.`);
        }

        for (const property of ["rightSide", "leftSide"]) {
            const sideId = line[property];

            if (sideId !== null && sideId !== undefined && !sidedefs.has(sideId)) {
                errors.push(
                    `La línea "${line.id}" referencia un sidedef inexistente en ${property}: "${sideId}".`
                );
            }
        }

        if (
            line.rightSide == null &&
            line.leftSide == null
        ) {
            errors.push(
                `La línea "${line.id}" no tiene ningún sidedef asociado.`
            );
        }

        if (
            line.rightSide != null &&
            line.rightSide === line.leftSide
        ) {
            errors.push(
                `La línea "${line.id}" utiliza el mismo sidedef en ambos lados.`
            );
        }

        if (typeof line.blocking !== "boolean") {
            errors.push(`La línea "${line.id}" debe definir blocking como boolean.`);
        }

        if (
            line.tag !== undefined &&
            !Number.isInteger(line.tag)
        ) {
            errors.push(`La línea "${line.id}" tiene un tag inválido.`);
        }
    }
}

function validateEntities(entities, errors) {
    for (let i = 0; i < entities.length; i++) {
        const entity = entities[i];

        if (!entity || typeof entity !== "object" || Array.isArray(entity)) {
            errors.push(`La entidad en posición ${i} debe ser un objeto.`);
        }
    }
}

function validateMaterialReference(materialId, materials, description, errors) {
    // null significa que ese material no está asignado.
    if (materialId == null) {
        return;
    }

    if (typeof materialId !== "string" || !materials.has(materialId)) {
        errors.push(
            `${description} referencia un material inexistente: "${materialId}".`
        );
    }
}
