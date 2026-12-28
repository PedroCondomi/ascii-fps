import { createAsciiFrameBuffer, SURFACE_TYPE } from "./ascii-frame-buffer.js";
import { getAsciiTextureIndex } from "./ascii-textures.js";

const NEAR_CLIP = 0.05;
const GEOMETRY_EPSILON = 1e-7;
const DEPTH_EPSILON = 1e-4;
const SHADOW_RAY_EPSILON = 1e-4;
const SHADOW_CANDIDATE_CELL_SIZE = 2;
const SHADOW_CANDIDATE_MARGIN = SHADOW_CANDIDATE_CELL_SIZE * 1.5;

const ASCII_STYLE = Object.freeze({
    wallChar: "#".charCodeAt(0),
    floorChar: ".".charCodeAt(0),
    ceilingChar: "'".charCodeAt(0)
});

const DEFAULT_TEXTURE_COLOR = 0xD0D0D0;
const DEFAULT_LIGHTING = Object.freeze({
    ambient: 0.22,
    directional: Object.freeze({
        x: -0.35,
        y: -0.45,
        z: 0.82,
        intensity: 0.5,
        color: "#FFFFFF"
    })
});

/**
 * Renderer sectorial 2.5D.
 *
 * - El BSP ordena las hojas front-to-back.
 * - Los subsectors aportan los segmentos ya fragmentados.
 * - Los sidedefs de dos sectores definen portales.
 * - Cada portal transmite únicamente intervalos verticales visibles por columna.
 * - Un buffer de cobertura por sector evita ciclos y trabajo repetido.
 *
 * Toda la preparación costosa se realiza una sola vez al crear el renderer.
 */
export function createRenderer25D(map, topology, bspTree, subsectorGeometry, viewport, textureLibrary = new Map()) {
    validateInputs(map, topology, bspTree, subsectorGeometry, viewport);

    const width = viewport.width;
    const height = viewport.height;
    const cellAspect = viewport.cellAspect ?? 0.55;
    const frame = createAsciiFrameBuffer(width, height);
    if (!(textureLibrary instanceof Map)) {
        throw new Error("La biblioteca de texturas debe ser un Map preparado por loadAsciiTextures().");
    }

    const sectorById = new Map(map.sectors.map(sector => [sector.id, sector]));
    const sidedefById = new Map(map.sidedefs.map(side => [side.id, side]));
    const lineById = new Map(map.lines.map(line => [line.id, line]));
    const vertexById = new Map(map.vertices.map(vertex => [vertex.id, vertex]));
    const shadowOccluders = buildShadowOccluders(
        map, sectorById, sidedefById, vertexById
    );
    const lighting = prepareLighting(map.lighting, map.lights, shadowOccluders);
    const materialIdByName = new Map();
    const surfaceTable = [null];
    let nextSurfaceId = 1;

    const materialTextures = [null];
    for (let i = 0; i < map.materials.length; i++) {
        const material = map.materials[i];
        const materialId = i + 1;
        materialIdByName.set(material.id, materialId);
        materialTextures[materialId] = {
            texture: textureLibrary.get(material.texture) ?? null,
            repeatX: material.repeatX,
            repeatY: material.repeatY
        };
    }

    const sectorRenderData = new Map();
    for (const sector of map.sectors) {
        const loops = topology.sectors[sector.id].loops;
        const floorSurfaceId = nextSurfaceId++;
        const ceilingSurfaceId = nextSurfaceId++;

        surfaceTable[floorSurfaceId] = {
            type: SURFACE_TYPE.FLOOR,
            sectorId: sector.id,
            normal: { x: 0, y: 0, z: 1 },
            planeHeight: sector.floorHeight
        };
        surfaceTable[ceilingSurfaceId] = {
            type: SURFACE_TYPE.CEILING,
            sectorId: sector.id,
            normal: { x: 0, y: 0, z: -1 },
            planeHeight: sector.ceilingHeight
        };

        sectorRenderData.set(sector.id, {
            sector,
            loops,
            bounds: getSectorBounds(loops),
            floorSurfaceId,
            ceilingSurfaceId,
            floorMaterialId: materialIdByName.get(sector.floorMaterial) ?? 0,
            ceilingMaterialId: materialIdByName.get(sector.ceilingMaterial) ?? 0
        });
    }

    const subsectorsByLeaf = new Map();

    for (const subsector of subsectorGeometry.subsectors) {
        let list = subsectorsByLeaf.get(subsector.leafId);
        if (!list) {
            list = [];
            subsectorsByLeaf.set(subsector.leafId, list);
        }

        const prepared = prepareSubsector(
            subsector,
            sectorById,
            sidedefById,
            lineById,
            vertexById,
            materialIdByName,
            surfaceTable,
            () => nextSurfaceId++
        );
        list.push(prepared);
    }

    const leafIdByNode = new Map();
    const sectorIdsByNode = new WeakMap();
    indexBSPMembership(bspTree, leafIdByNode, subsectorsByLeaf, sectorIdsByNode);

    const stats = createStats();

    function render(camera) {
        validateCamera(camera);
        frame.clear();
        resetStats(stats);

        const cameraSector = findCameraSector(
            camera.x,
            camera.y,
            sectorRenderData
        );

        if (!cameraSector) {
            return {
                frame,
                stats,
                cameraSectorId: null,
                visibleSectorIds: []
            };
        }

        const cos = Math.cos(camera.angle);
        const sin = Math.sin(camera.angle);
        const focalX = width / (2 * Math.tan(camera.fov * 0.5));
        const focalY = focalX * cellAspect;
        const centerY = height * 0.5 + (camera.pitch ?? 0);

        const context = {
            width,
            height,
            sectorRenderData,
            camera,
            forwardX: cos,
            forwardY: sin,
            rightX: -sin,
            rightY: cos,
            centerX: width * 0.5,
            centerY,
            focalX,
            focalY,
            materialTextures,
            lighting
        };

        // El BSP se consulta únicamente para los sectores que resultan visibles.
        // Sus ramas se recorren front-to-back y se descartan las que no contienen
        // subsectors del sector solicitado.
        const sectorSegmentCache = new Map();
        const getOrderedSegmentsForSector = sectorId => {
            let segments = sectorSegmentCache.get(sectorId);
            if (!segments) {
                segments = collectSectorSegments(
                    bspTree,
                    sectorId,
                    camera,
                    leafIdByNode,
                    subsectorsByLeaf,
                    sectorIdsByNode,
                    stats
                );
                sectorSegmentCache.set(sectorId, segments);
            }
            return segments;
        };

        const visibleSectorIds = traverseVisibleSectors(
            cameraSector,
            getOrderedSegmentsForSector,
            context,
            frame,
            stats
        );

        return {
            frame,
            stats,
            cameraSectorId: cameraSector.sector.id,
            visibleSectorIds
        };
    }

    return {
        render,
        setLights(lights) {
            lighting.lights = preparePointLights(lights, shadowOccluders);
        },
        addLight(light) {
            if (lighting.lights.length >= 32) {
                throw new Error("El renderer admite hasta 32 luces puntuales por mapa.");
            }
            const index = lighting.lights.length;
            lighting.lights.push(preparePointLight(light, index, {}, shadowOccluders));
            return index;
        },
        updateLight(index, light) {
            const target = lighting.lights[index];
            if (!target) throw new Error(`No existe una luz puntual en el índice ${index}.`);
            preparePointLight(light, index, target, shadowOccluders);
        },
        updateLightPosition(index, x, y, z) {
            const target = lighting.lights[index];
            if (!target) throw new Error(`No existe una luz puntual en el índice ${index}.`);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
                throw new Error("La posición de la luz debe contener coordenadas numéricas finitas.");
            }
            target.x = x;
            target.y = y;
            target.z = z;
            updateShadowCandidates(target, shadowOccluders, false);
        },
        frame,
        stats,
        surfaceTable,
        materialTable: [null, ...map.materials],
        textureCount: textureLibrary.size,
        get lightCount() { return lighting.lights.length; },
        viewport: { width, height, cellAspect }
    };
}

function prepareLighting(settings = {}, lights = [], shadowOccluders = []) {
    settings ??= {};
    if (typeof settings !== "object" || Array.isArray(settings)) {
        throw new Error('"lighting" debe ser un objeto.');
    }

    const ambient = settings.ambient ?? DEFAULT_LIGHTING.ambient;
    if (!Number.isFinite(ambient) || ambient < 0 || ambient > 1) {
        throw new Error("lighting.ambient debe estar entre 0 y 1.");
    }

    const directionalSource = settings.directional === undefined
        ? DEFAULT_LIGHTING.directional
        : settings.directional;
    if (directionalSource && (
        ![directionalSource.x, directionalSource.y, directionalSource.z, directionalSource.intensity].every(Number.isFinite) ||
        directionalSource.intensity < 0 || directionalSource.intensity > 4
    )) {
        throw new Error("lighting.directional requiere x, y, z e intensity válidos (0 a 4).");
    }

    let directionX = 0;
    let directionY = 0;
    let directionZ = 1;
    let directionalIntensity = 0;
    let directionalRed = 1;
    let directionalGreen = 1;
    let directionalBlue = 1;

    if (directionalSource) {
        const length = Math.hypot(
            directionalSource.x,
            directionalSource.y,
            directionalSource.z
        );
        if (length > 0) {
            directionX = directionalSource.x / length;
            directionY = directionalSource.y / length;
            directionZ = directionalSource.z / length;
        }
        directionalIntensity = directionalSource.intensity ?? 0;
        const color = parseColor(directionalSource.color ?? "#FFFFFF");
        directionalRed = ((color >> 16) & 255) / 255;
        directionalGreen = ((color >> 8) & 255) / 255;
        directionalBlue = (color & 255) / 255;
    }

    return {
        ambient,
        directionX,
        directionY,
        directionZ,
        directionalIntensity,
        directionalRed,
        directionalGreen,
        directionalBlue,
        lights: preparePointLights(lights, shadowOccluders)
    };
}

function preparePointLights(lights = [], shadowOccluders = []) {
    if (!Array.isArray(lights)) {
        throw new Error('"lights" debe ser un array.');
    }
    if (lights.length > 32) {
        throw new Error("El renderer admite hasta 32 luces puntuales por mapa.");
    }

    return lights.map((light, index) =>
        preparePointLight(light, index, {}, shadowOccluders)
    );
}

function preparePointLight(light, index, target, shadowOccluders = []) {
    if (!light || !Number.isFinite(light.x) || !Number.isFinite(light.y) ||
        !Number.isFinite(light.z) || !Number.isFinite(light.radius) || light.radius <= 0 ||
        !Number.isFinite(light.intensity) || light.intensity < 0 || light.intensity > 4) {
        throw new Error(`La luz puntual ${index} tiene posición o parámetros inválidos.`);
    }

    const color = parseColor(light.color ?? "#FFFFFF");
    target.x = light.x;
    target.y = light.y;
    target.z = light.z;
    target.radius = light.radius;
    target.radiusSquared = light.radius * light.radius;
    target.inverseRadius = 1 / light.radius;
    target.intensity = light.intensity;
    target.red = ((color >> 16) & 255) / 255;
    target.green = ((color >> 8) & 255) / 255;
    target.blue = (color & 255) / 255;
    target.castsShadows = light.shadows !== false;
    target.shadowOccluders = target.castsShadows
        ? collectShadowCandidates(target, shadowOccluders)
        : [];
    target.shadowCellX = Math.floor(target.x / SHADOW_CANDIDATE_CELL_SIZE);
    target.shadowCellY = Math.floor(target.y / SHADOW_CANDIDATE_CELL_SIZE);
    return target;
}

function buildShadowOccluders(map, sectorById, sidedefById, vertexById) {
    const result = [];

    for (const line of map.lines) {
        const start = vertexById.get(line.start);
        const end = vertexById.get(line.end);
        if (!start || !end) continue;

        const dx = end.x - start.x;
        const dy = end.y - start.y;
        if (dx * dx + dy * dy <= 1e-12) continue;

        const leftSide = line.leftSide ? sidedefById.get(line.leftSide) : null;
        const rightSide = line.rightSide ? sidedefById.get(line.rightSide) : null;
        const leftSector = leftSide ? sectorById.get(leftSide.sector) : null;
        const rightSector = rightSide ? sectorById.get(rightSide.sector) : null;
        const front = leftSector ?? rightSector;
        if (!front) continue;

        const ranges = [];
        if (!leftSector || !rightSector) {
            ranges.push({ low: front.floorHeight, high: front.ceilingHeight });
        } else {
            const minFloor = Math.min(leftSector.floorHeight, rightSector.floorHeight);
            const maxFloor = Math.max(leftSector.floorHeight, rightSector.floorHeight);
            const minCeiling = Math.min(leftSector.ceilingHeight, rightSector.ceilingHeight);
            const maxCeiling = Math.max(leftSector.ceilingHeight, rightSector.ceilingHeight);
            const openLow = maxFloor;
            const openHigh = minCeiling;

            if (openHigh - openLow <= GEOMETRY_EPSILON) {
                // Cuando los sectores no comparten una abertura, cada lado
                // aporta su propio tramo sólido. No rellenamos el posible
                // hueco vertical entre sectores que no se superponen.
                ranges.push(
                    { low: leftSector.floorHeight, high: leftSector.ceilingHeight },
                    { low: rightSector.floorHeight, high: rightSector.ceilingHeight }
                );
            } else {
                if (maxFloor - minFloor > GEOMETRY_EPSILON) {
                    ranges.push({ low: minFloor, high: maxFloor });
                }
                if (maxCeiling - minCeiling > GEOMETRY_EPSILON) {
                    ranges.push({ low: minCeiling, high: maxCeiling });
                }
            }
        }

        const validRanges = ranges.filter(range => range.high - range.low > GEOMETRY_EPSILON);
        if (validRanges.length === 0) continue;

        result.push({
            ax: start.x,
            ay: start.y,
            dx,
            dy,
            minX: Math.min(start.x, end.x),
            maxX: Math.max(start.x, end.x),
            minY: Math.min(start.y, end.y),
            maxY: Math.max(start.y, end.y),
            ranges: validRanges
        });
    }

    return result;
}

function collectShadowCandidates(light, occluders) {
    const reach = light.radius + SHADOW_CANDIDATE_MARGIN;
    const minX = light.x - reach;
    const maxX = light.x + reach;
    const minY = light.y - reach;
    const maxY = light.y + reach;
    const candidates = [];

    for (let i = 0; i < occluders.length; i++) {
        const wall = occluders[i];
        if (
            wall.maxX < minX || wall.minX > maxX ||
            wall.maxY < minY || wall.minY > maxY
        ) continue;
        candidates.push(wall);
    }

    return candidates;
}

function updateShadowCandidates(light, occluders, force) {
    if (!light.castsShadows) return;

    const cellX = Math.floor(light.x / SHADOW_CANDIDATE_CELL_SIZE);
    const cellY = Math.floor(light.y / SHADOW_CANDIDATE_CELL_SIZE);
    if (!force && cellX === light.shadowCellX && cellY === light.shadowCellY) return;

    light.shadowOccluders = collectShadowCandidates(light, occluders);
    light.shadowCellX = cellX;
    light.shadowCellY = cellY;
}

function isOccludedByWall(light, x, y, z) {
    const rayX = x - light.x;
    const rayY = y - light.y;
    const rayZ = z - light.z;
    const rayMinX = Math.min(light.x, x) - GEOMETRY_EPSILON;
    const rayMaxX = Math.max(light.x, x) + GEOMETRY_EPSILON;
    const rayMinY = Math.min(light.y, y) - GEOMETRY_EPSILON;
    const rayMaxY = Math.max(light.y, y) + GEOMETRY_EPSILON;
    const rayMinZ = Math.min(light.z, z) - GEOMETRY_EPSILON;
    const rayMaxZ = Math.max(light.z, z) + GEOMETRY_EPSILON;
    const candidates = light.shadowOccluders;

    for (let i = 0; i < candidates.length; i++) {
        const wall = candidates[i];
        if (
            wall.maxX < rayMinX || wall.minX > rayMaxX ||
            wall.maxY < rayMinY || wall.minY > rayMaxY
        ) continue;

        const ranges = wall.ranges;
        let verticalOverlap = false;
        for (let rangeIndex = 0; rangeIndex < ranges.length; rangeIndex++) {
            const range = ranges[rangeIndex];
            if (range.high >= rayMinZ && range.low <= rayMaxZ) {
                verticalOverlap = true;
                break;
            }
        }
        if (!verticalOverlap) continue;

        const denominator = rayX * wall.dy - rayY * wall.dx;
        if (Math.abs(denominator) <= 1e-10) continue;

        const offsetX = wall.ax - light.x;
        const offsetY = wall.ay - light.y;
        const t = (offsetX * wall.dy - offsetY * wall.dx) / denominator;
        if (t <= SHADOW_RAY_EPSILON || t >= 1 - SHADOW_RAY_EPSILON) continue;

        const u = (offsetX * rayY - offsetY * rayX) / denominator;
        if (u < -GEOMETRY_EPSILON || u > 1 + GEOMETRY_EPSILON) continue;

        const hitZ = light.z + rayZ * t;
        for (let rangeIndex = 0; rangeIndex < ranges.length; rangeIndex++) {
            const range = ranges[rangeIndex];
            if (hitZ >= range.low - GEOMETRY_EPSILON &&
                hitZ <= range.high + GEOMETRY_EPSILON) {
                return true;
            }
        }
    }

    return false;
}

function parseColor(value) {
    if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) {
        throw new Error(`Color inválido: ${value}. Se esperaba #RRGGBB.`);
    }
    return Number.parseInt(value.slice(1), 16);
}

/**
 * Iluminación por celda. No crea objetos ni modifica la textura original.
 * El color base proviene de la paleta de la textura; la luz solo lo modula.
 */
function prepareSurfaceLighting(normalX, normalY, normalZ, sectorLight, lighting) {
    const directionalDot = Math.max(0,
        normalX * lighting.directionX +
        normalY * lighting.directionY +
        normalZ * lighting.directionZ
    );
    const directional = directionalDot * lighting.directionalIntensity * sectorLight;

    return {
        normalX,
        normalY,
        normalZ,
        sectorLight,
        red: lighting.ambient + directional * lighting.directionalRed,
        green: lighting.ambient + directional * lighting.directionalGreen,
        blue: lighting.ambient + directional * lighting.directionalBlue
    };
}

/**
 * Iluminación por celda. La parte direccional ya viene calculada por superficie;
 * aquí solo se evalúan las luces puntuales que pueden alcanzar esta posición.
 */
function applyLighting(baseColor, x, y, z, surfaceLighting, lighting) {
    let redLight = surfaceLighting.red;
    let greenLight = surfaceLighting.green;
    let blueLight = surfaceLighting.blue;
    const normalX = surfaceLighting.normalX;
    const normalY = surfaceLighting.normalY;
    const normalZ = surfaceLighting.normalZ;
    const sectorLight = surfaceLighting.sectorLight;

    const pointLights = lighting.lights;
    for (let i = 0; i < pointLights.length; i++) {
        const light = pointLights[i];
        const dx = light.x - x;
        const dy = light.y - y;
        const dz = light.z - z;

        // Si la superficie no mira hacia la luz, no hace falta calcular distancia.
        const normalDistance = normalX * dx + normalY * dy + normalZ * dz;
        if (normalDistance <= 0) continue;

        const distanceSquared = dx * dx + dy * dy + dz * dz;
        if (distanceSquared >= light.radiusSquared || distanceSquared <= 1e-8) continue;

        const distance = Math.sqrt(distanceSquared);
        const inverseDistance = 1 / distance;
        const diffuse = normalDistance * inverseDistance;
        const falloff = 1 - distance * light.inverseRadius;
        const strength = diffuse * falloff * falloff * light.intensity * sectorLight;
        if (strength <= 1e-5) continue;
        if (light.castsShadows && isOccludedByWall(light, x, y, z)) continue;
        redLight += strength * light.red;
        greenLight += strength * light.green;
        blueLight += strength * light.blue;
    }

    const red = Math.min(255, Math.round(((baseColor >> 16) & 255) * redLight));
    const green = Math.min(255, Math.round(((baseColor >> 8) & 255) * greenLight));
    const blue = Math.min(255, Math.round((baseColor & 255) * blueLight));
    return (red << 16) | (green << 8) | blue;
}

function createStats() {
    return {
        nodesVisited: 0,
        leavesVisited: 0,
        sectorsVisited: 0,
        subsectorsVisited: 0,
        segmentsTested: 0,
        segmentsBackfaceCulled: 0,
        segmentsNearCulled: 0,
        segmentsOutsideView: 0,
        wallColumns: 0,
        wallCellsWritten: 0,
        planeCellsWritten: 0,
        portalTests: 0,
        portalsVisible: 0,
        portalCellsPassed: 0,
        portalCoverageCulled: 0,
        portalDepthCulled: 0
    };
}

function validateInputs(map, topology, bspTree, subsectorGeometry, viewport) {
    if (!map || !Array.isArray(map.sectors) || !topology?.sectors || !bspTree ||
        !Array.isArray(subsectorGeometry?.subsectors)) {
        throw new Error("Faltan datos para preparar el renderizador 2.5D.");
    }

    if (!viewport || !Number.isInteger(viewport.width) || viewport.width < 1 ||
        !Number.isInteger(viewport.height) || viewport.height < 1) {
        throw new Error("El viewport debe tener ancho y alto enteros positivos.");
    }
}

function validateCamera(camera) {
    if (!camera || !Number.isFinite(camera.x) || !Number.isFinite(camera.y) ||
        !Number.isFinite(camera.z) || !Number.isFinite(camera.angle) ||
        !Number.isFinite(camera.fov) || camera.fov <= 0 || camera.fov >= Math.PI) {
        throw new Error("La cámara 2.5D no tiene parámetros válidos.");
    }
}

function prepareSubsector(
    subsector,
    sectorById,
    sidedefById,
    lineById,
    vertexById,
    materialIdByName,
    surfaceTable,
    allocateSurfaceId
) {
    const sector = sectorById.get(subsector.sectorId);
    const wallSegments = [];

    for (const edge of subsector.boundarySegs) {
        if (edge.isMiniseg) continue;

        const sidedef = sidedefById.get(edge.sidedefId);
        const line = lineById.get(edge.lineId);
        if (!sidedef || !line || !sector) continue;

        const oppositeSideId = line.leftSide === edge.sidedefId
            ? line.rightSide
            : line.leftSide;
        const oppositeSide = oppositeSideId ? sidedefById.get(oppositeSideId) : null;
        const backSector = oppositeSide ? sectorById.get(oppositeSide.sector) : null;

        const surfaceId = allocateSurfaceId();
        const dx = edge.end.x - edge.start.x;
        const dy = edge.end.y - edge.start.y;
        const length = Math.hypot(dx, dy);
        const sideIsLeft = line.leftSide === edge.sidedefId;
        const sourceStartId = sideIsLeft ? line.start : line.end;
        const sourceEndId = sideIsLeft ? line.end : line.start;
        const sourceStart = vertexById.get(sourceStartId);
        const sourceEnd = vertexById.get(sourceEndId);
        const sourceDx = sourceEnd.x - sourceStart.x;
        const sourceDy = sourceEnd.y - sourceStart.y;
        const sourceLength = Math.hypot(sourceDx, sourceDy);
        const sourceLengthSquared = sourceDx * sourceDx + sourceDy * sourceDy;
        const sourceTStart = sourceLengthSquared > 0
            ? ((edge.start.x - sourceStart.x) * sourceDx +
                (edge.start.y - sourceStart.y) * sourceDy) / sourceLengthSquared
            : 0;
        const uStart = sourceTStart * sourceLength + sidedef.offsetX;

        surfaceTable[surfaceId] = {
            type: SURFACE_TYPE.WALL,
            lineId: edge.lineId,
            sidedefId: edge.sidedefId,
            sectorId: edge.sectorId,
            start: edge.start,
            end: edge.end,
            length,
            sourceLineLength: sourceLength,
            uStart,
            offsetY: sidedef.offsetY,
            normal: length > 0
                ? { x: -dy / length, y: dx / length, z: 0 }
                : { x: 0, y: 0, z: 0 }
        };

        const preparedSegment = {
            id: edge.id,
            surfaceId,
            start: edge.start,
            end: edge.end,
            dx,
            dy,
            length,
            uStart,
            lineId: edge.lineId,
            sidedefId: edge.sidedefId,
            lineSide: edge.lineSide,
            sector,
            sidedef,
            line,
            backSector,
            middleMaterialId: materialIdByName.get(sidedef.middleMaterial) ?? 0,
            upperMaterialId: materialIdByName.get(sidedef.upperMaterial) ?? 0,
            lowerMaterialId: materialIdByName.get(sidedef.lowerMaterial) ?? 0
        };
        preparedSegment.wallSpans = getWallSpans(preparedSegment);
        wallSegments.push(preparedSegment);
    }

    return {
        id: subsector.id,
        leafId: subsector.leafId,
        sectorId: subsector.sectorId,
        wallSegments
    };
}

function indexBSPMembership(node, leafLookup, subsectorsByLeaf, sectorIdsByNode, counter = { value: 0 }) {
    if (node.type === "leaf") {
        const leafId = `leaf:${counter.value++}`;
        leafLookup.set(node, leafId);
        const sectorIds = new Set(
            (subsectorsByLeaf.get(leafId) ?? []).map(subsector => subsector.sectorId)
        );
        sectorIdsByNode.set(node, sectorIds);
        return sectorIds;
    }

    const frontIds = indexBSPMembership(node.front, leafLookup, subsectorsByLeaf, sectorIdsByNode, counter);
    const backIds = indexBSPMembership(node.back, leafLookup, subsectorsByLeaf, sectorIdsByNode, counter);
    const sectorIds = new Set(frontIds);
    for (const sectorId of backIds) sectorIds.add(sectorId);
    sectorIdsByNode.set(node, sectorIds);
    return sectorIds;
}

function collectSectorSegments(node, sectorId, camera, leafIdByNode, subsectorsByLeaf, sectorIdsByNode, stats) {
    const segments = [];
    const seen = new Set();

    function visit(current) {
        if (!sectorIdsByNode.get(current)?.has(sectorId)) return;

        if (current.type === "leaf") {
            stats.leavesVisited++;
            const leafId = leafIdByNode.get(current);
            const subsectors = subsectorsByLeaf.get(leafId) ?? [];
            for (const subsector of subsectors) {
                if (subsector.sectorId !== sectorId) continue;
                stats.subsectorsVisited++;
                for (const segment of subsector.wallSegments) {
                    if (seen.has(segment.id)) continue;
                    seen.add(segment.id);
                    segments.push(segment);
                }
            }
            return;
        }

        stats.nodesVisited++;
        const partition = current.partition;
        const distance = partition.dx * (camera.y - partition.y) -
            partition.dy * (camera.x - partition.x);
        const nearNode = distance >= 0 ? current.front : current.back;
        const farNode = distance >= 0 ? current.back : current.front;
        visit(nearNode);
        visit(farNode);
    }

    visit(node);
    return segments;
}

function traverseVisibleSectors(cameraSector, getOrderedSegmentsForSector, context, frame, stats) {
    const width = context.width;
    const processedMasks = new Map();
    const pendingMasks = new Map();
    const queued = new Set();
    const queue = [];
    const visibleSectorIds = [];
    const visibleSet = new Set();

    enqueueVisibility(
        cameraSector.sector.id,
        createFullClipMask(width, context.height),
        processedMasks,
        pendingMasks,
        queued,
        queue,
        stats
    );

    let queueIndex = 0;
    while (queueIndex < queue.length) {
        const sectorId = queue[queueIndex++];
        queued.delete(sectorId);

        const clipColumns = pendingMasks.get(sectorId);
        pendingMasks.delete(sectorId);
        if (!clipColumns || !hasVisibleCells(clipColumns)) continue;

        let processed = processedMasks.get(sectorId);
        if (!processed) {
            processed = createEmptyClipMask(width);
            processedMasks.set(sectorId, processed);
        }

        mergeClipMask(processed, clipColumns);
        const sectorData = context.sectorRenderData.get(sectorId);
        if (!sectorData) continue;

        if (!visibleSet.has(sectorId)) {
            visibleSet.add(sectorId);
            visibleSectorIds.push(sectorId);
        }
        stats.sectorsVisited++;
        const segments = getOrderedSegmentsForSector(sectorId);
        for (const segment of segments) {
            drawWallSegment(segment, context, frame, stats, clipColumns);
        }

        drawSectorPlanes(sectorData, context, frame, stats, clipColumns);

        for (const segment of segments) {
            if (!segment.backSector) continue;
            stats.portalTests++;
            const targetMask = projectPortalVisibility(
                segment,
                context,
                frame,
                clipColumns,
                stats
            );
            if (!targetMask) continue;

            enqueueVisibility(
                segment.backSector.id,
                targetMask,
                processedMasks,
                pendingMasks,
                queued,
                queue,
                stats
            );
        }
    }

    return visibleSectorIds;
}

function drawWallSegment(segment, context, frame, stats, clipColumns) {
    stats.segmentsTested++;

    const { camera, forwardX, forwardY, rightX, rightY, centerX, centerY, focalX, focalY } = context;
    if (!isFrontFacing(segment, camera)) {
        stats.segmentsBackfaceCulled++;
        return;
    }

    const projected = projectSegment(segment, context, stats);
    if (!projected) return;

    const spans = segment.wallSpans;
    if (spans.length === 0) return;

    const inverseSegmentLength = segment.length > 0 ? 1 / segment.length : 0;
    const normalX = -segment.dy * inverseSegmentLength;
    const normalY = segment.dx * inverseSegmentLength;
    const sectorLightLevel = segment.sector.lightLevel;
    const surfaceLighting = prepareSurfaceLighting(
        normalX, normalY, 0, sectorLightLevel, context.lighting
    );

    const { screenXA, screenXB, depthA, depthB, sourceT0, sourceT1, xStart, xEnd } = projected;

    for (let x = xStart; x <= xEnd; x++) {
        const clipIntervals = clipColumns[x];
        if (!clipIntervals?.length) continue;

        const screenLambda = screenXB === screenXA
            ? 0.5
            : ((x + 0.5) - screenXA) / (screenXB - screenXA);
        if (screenLambda < 0 || screenLambda > 1) continue;

        const inverseDepth = (1 - screenLambda) / depthA + screenLambda / depthB;
        if (inverseDepth <= 0) continue;

        const depth = 1 / inverseDepth;
        const clippedSegmentT = (screenLambda / depthB) / inverseDepth;
        const sourceSegmentT = sourceT0 + (sourceT1 - sourceT0) * clippedSegmentT;
        const u = segment.uStart + sourceSegmentT * segment.length;
        stats.wallColumns++;

        for (const span of spans) {
            const materialTexture = context.materialTextures[span.materialId];
            const texture = materialTexture?.texture;
            const repeatX = materialTexture?.repeatX ?? 1;
            const repeatY = materialTexture?.repeatY ?? 1;
            const topY = centerY - (span.high - camera.z) * focalY * inverseDepth;
            const bottomY = centerY - (span.low - camera.z) * focalY * inverseDepth;
            if (bottomY < 0 || topY >= frame.height) continue;

            const wallStart = Math.max(0, Math.floor(topY));
            const wallEnd = Math.min(frame.height - 1, Math.ceil(bottomY));

            for (const [clipTop, clipBottom] of clipIntervals) {
                const yStart = Math.max(wallStart, clipTop);
                const yEnd = Math.min(wallEnd, clipBottom);
                for (let y = yStart; y <= yEnd; y++) {
                    const index = y * frame.width + x;
                    const worldZ = camera.z + (centerY - (y + 0.5)) / (focalY * inverseDepth);
                    const v = worldZ - segment.sector.floorHeight + segment.sidedef.offsetY;

                    let charCode = ASCII_STYLE.wallChar;
                    let baseColor = DEFAULT_TEXTURE_COLOR;
                    if (texture) {
                        const sampleIndex = getAsciiTextureIndex(
                            texture, u, v, repeatX, repeatY
                        );
                        charCode = texture.charCodes[sampleIndex];
                        if (texture.colorIndices) {
                            baseColor = texture.paletteColors[texture.colorIndices[sampleIndex]];
                        }
                    }

                    const worldX = segment.start.x + segment.dx * sourceSegmentT;
                    const worldY = segment.start.y + segment.dy * sourceSegmentT;
                    const color = applyLighting(
                        baseColor, worldX, worldY, worldZ,
                        surfaceLighting, context.lighting
                    );

                    if (frame.writeCell(
                        index,
                        depth,
                        charCode,
                        color,
                        span.materialId,
                        SURFACE_TYPE.WALL,
                        u,
                        v,
                        segment.surfaceId
                    )) {
                        stats.wallCellsWritten++;
                    }
                }
            }
        }
    }
}

function projectPortalVisibility(segment, context, frame, parentClip, stats) {
    // En la línea compartida, el jugador puede quedar exactamente sobre el
    // portal. En ese caso el lado firmado es 0 y el backface culling estricto
    // impediría visitar el sector contiguo durante ese frame.
    if (!segment.backSector || !isFrontFacing(segment, context.camera, true)) return null;

    const openLow = Math.max(segment.sector.floorHeight, segment.backSector.floorHeight);
    const openHigh = Math.min(segment.sector.ceilingHeight, segment.backSector.ceilingHeight);
    if (openHigh - openLow <= GEOMETRY_EPSILON) return null;

    // Si la cámara está sobre el portal o a menos de NEAR_CLIP, la proyección
    // normal puede descartar ambos extremos antes de calcular la abertura.
    // Para la máscara usamos una cámara virtual apenas dentro del sector actual.
    const projectionContext = getPortalProjectionContext(segment, context);
    const projected = projectSegment(segment, projectionContext, stats, false);
    if (!projected) return null;

    const { camera, centerY, focalY } = context;
    const { screenXA, screenXB, depthA, depthB, xStart, xEnd } = projected;
    const targetMask = createEmptyClipMask(frame.width);
    let visibleCells = 0;

    for (let x = xStart; x <= xEnd; x++) {
        const parentIntervals = parentClip[x];
        if (!parentIntervals?.length) continue;

        const lambda = screenXB === screenXA
            ? 0.5
            : ((x + 0.5) - screenXA) / (screenXB - screenXA);
        if (lambda < 0 || lambda > 1) continue;

        const inverseDepth = (1 - lambda) / depthA + lambda / depthB;
        if (inverseDepth <= 0) continue;
        const portalDepth = 1 / inverseDepth;

        const topY = centerY - (openHigh - camera.z) * focalY * inverseDepth;
        const bottomY = centerY - (openLow - camera.z) * focalY * inverseDepth;
        if (bottomY < 0 || topY >= frame.height) continue;

        const apertureTop = Math.max(0, Math.ceil(topY - 0.5));
        const apertureBottom = Math.min(frame.height - 1, Math.floor(bottomY - 0.5));
        if (apertureBottom < apertureTop) continue;

        for (const [parentTop, parentBottom] of parentIntervals) {
            const yStart = Math.max(apertureTop, parentTop);
            const yEnd = Math.min(apertureBottom, parentBottom);
            if (yEnd < yStart) continue;

            let runStart = -1;
            for (let y = yStart; y <= yEnd; y++) {
                const cellDepth = frame.depth[y * frame.width + x];
                const visible = cellDepth + DEPTH_EPSILON >= portalDepth;

                if (visible) {
                    visibleCells++;
                    if (runStart < 0) runStart = y;
                } else {
                    if (runStart >= 0) {
                        addInterval(targetMask[x], runStart, y - 1);
                        runStart = -1;
                    }
                    stats.portalDepthCulled++;
                }
            }
            if (runStart >= 0) addInterval(targetMask[x], runStart, yEnd);
        }
    }

    if (visibleCells === 0) return null;
    stats.portalsVisible++;
    stats.portalCellsPassed += visibleCells;
    return targetMask;
}

function getPortalProjectionContext(segment, context) {
    const length = segment.length;
    if (length <= GEOMETRY_EPSILON) return context;

    const { camera } = context;
    const side = segment.dx * (camera.y - segment.start.y) -
        segment.dy * (camera.x - segment.start.x);
    const signedDistance = side / length;

    if (signedDistance >= NEAR_CLIP) return context;

    // La normal apunta al lado del sector dueño del segmento (lado positivo).
    // Se desplaza únicamente la cámara usada para proyectar este portal; la
    // cámara real, las paredes, los planos y las profundidades del frame no cambian.
    const normalX = -segment.dy / length;
    const normalY = segment.dx / length;
    const targetDistance = NEAR_CLIP * 1.01;
    const offsetDistance = targetDistance - signedDistance;

    return {
        ...context,
        camera: {
            ...camera,
            x: camera.x + normalX * offsetDistance,
            y: camera.y + normalY * offsetDistance
        }
    };
}

function projectSegment(segment, context, stats, countOutside = true) {
    const { camera, forwardX, forwardY, rightX, rightY, centerX, focalX } = context;
    const ax = segment.start.x - camera.x;
    const ay = segment.start.y - camera.y;
    const bx = segment.end.x - camera.x;
    const by = segment.end.y - camera.y;

    let depthA = ax * forwardX + ay * forwardY;
    let depthB = bx * forwardX + by * forwardY;
    let cameraXA = ax * rightX + ay * rightY;
    let cameraXB = bx * rightX + by * rightY;
    let sourceT0 = 0;
    let sourceT1 = 1;

    if (depthA < NEAR_CLIP && depthB < NEAR_CLIP) {
        if (countOutside) stats.segmentsNearCulled++;
        return null;
    }

    if (depthA < NEAR_CLIP) {
        const t = (NEAR_CLIP - depthA) / (depthB - depthA);
        cameraXA += (cameraXB - cameraXA) * t;
        depthA = NEAR_CLIP;
        sourceT0 = t;
    } else if (depthB < NEAR_CLIP) {
        const t = (NEAR_CLIP - depthB) / (depthA - depthB);
        cameraXB += (cameraXA - cameraXB) * t;
        depthB = NEAR_CLIP;
        sourceT1 = 1 - t;
    }

    const screenXA = centerX + cameraXA * focalX / depthA;
    const screenXB = centerX + cameraXB * focalX / depthB;

    if (Math.max(screenXA, screenXB) < 0 || Math.min(screenXA, screenXB) >= context.width) {
        if (countOutside) stats.segmentsOutsideView++;
        return null;
    }

    const xStart = Math.max(0, Math.floor(Math.min(screenXA, screenXB)));
    const xEnd = Math.min(context.width - 1, Math.ceil(Math.max(screenXA, screenXB)));
    if (xEnd < xStart) {
        if (countOutside) stats.segmentsOutsideView++;
        return null;
    }

    return { screenXA, screenXB, depthA, depthB, sourceT0, sourceT1, xStart, xEnd };
}

function isFrontFacing(segment, camera, allowCoplanar = false) {
    const side = segment.dx * (camera.y - segment.start.y) -
        segment.dy * (camera.x - segment.start.x);

    if (allowCoplanar) {
        // El producto cruzado escala con la longitud del segmento. Al escalar
        // la tolerancia por esa longitud mantenemos un epsilon en unidades
        // del mundo, independiente del tamaño del linedef.
        const boundaryTolerance = GEOMETRY_EPSILON * segment.length;
        return side >= -boundaryTolerance;
    }

    return side > GEOMETRY_EPSILON;
}

function getWallSpans(segment) {
    const front = segment.sector;
    const back = segment.backSector;

    if (!back) {
        return [{ low: front.floorHeight, high: front.ceilingHeight, materialId: segment.middleMaterialId }];
    }

    const openLow = Math.max(front.floorHeight, back.floorHeight);
    const openHigh = Math.min(front.ceilingHeight, back.ceilingHeight);

    if (openHigh - openLow <= GEOMETRY_EPSILON) {
        return [{ low: front.floorHeight, high: front.ceilingHeight, materialId: segment.middleMaterialId }];
    }

    const spans = [];
    if (front.ceilingHeight > openHigh + GEOMETRY_EPSILON) {
        spans.push({
            low: openHigh,
            high: front.ceilingHeight,
            materialId: segment.upperMaterialId || segment.middleMaterialId
        });
    }
    if (front.floorHeight < openLow - GEOMETRY_EPSILON) {
        spans.push({
            low: front.floorHeight,
            high: openLow,
            materialId: segment.lowerMaterialId || segment.middleMaterialId
        });
    }
    return spans;
}

function drawSectorPlanes(sectorData, context, frame, stats, clipColumns) {
    const { camera, forwardX, forwardY, rightX, rightY, centerX, centerY, focalX, focalY } = context;
    const { sector, loops, bounds } = sectorData;
    const width = frame.width;
    const height = frame.height;
    const floorLighting = prepareSurfaceLighting(0, 0, 1, sector.lightLevel, context.lighting);
    const ceilingLighting = prepareSurfaceLighting(0, 0, -1, sector.lightLevel, context.lighting);

    for (let y = 0; y < height; y++) {
        const verticalSlope = (centerY - (y + 0.5)) / focalY;
        if (Math.abs(verticalSlope) < 1e-9) continue;

        const isFloor = verticalSlope < 0;
        const planeHeight = isFloor ? sector.floorHeight : sector.ceilingHeight;
        const distance = (planeHeight - camera.z) / verticalSlope;
        if (distance <= NEAR_CLIP) continue;

        const materialId = isFloor ? sectorData.floorMaterialId : sectorData.ceilingMaterialId;
        const surfaceLighting = isFloor ? floorLighting : ceilingLighting;
        const materialTexture = context.materialTextures[materialId];
        const texture = materialTexture?.texture;
        const repeatX = materialTexture?.repeatX ?? 1;
        const repeatY = materialTexture?.repeatY ?? 1;

        for (let x = 0; x < width; x++) {
            if (!isYVisible(clipColumns[x], y)) continue;

            const cameraX = ((x + 0.5) - centerX) / focalX;
            const rayX = forwardX + rightX * cameraX;
            const rayY = forwardY + rightY * cameraX;
            const worldX = camera.x + distance * rayX;
            const worldY = camera.y + distance * rayY;

            if (
                worldX < bounds.minX || worldX > bounds.maxX ||
                worldY < bounds.minY || worldY > bounds.maxY ||
                !isInsideSector(worldX, worldY, loops)
            ) continue;

            let charCode = isFloor ? ASCII_STYLE.floorChar : ASCII_STYLE.ceilingChar;
            let baseColor = DEFAULT_TEXTURE_COLOR;
            if (texture) {
                const sampleIndex = getAsciiTextureIndex(
                    texture, worldX, worldY, repeatX, repeatY
                );
                charCode = texture.charCodes[sampleIndex];
                if (texture.colorIndices) {
                    baseColor = texture.paletteColors[texture.colorIndices[sampleIndex]];
                }
            }

            const color = applyLighting(
                baseColor, worldX, worldY, planeHeight,
                surfaceLighting, context.lighting
            );

            const written = frame.writeCell(
                y * width + x,
                distance,
                charCode,
                color,
                materialId,
                isFloor ? SURFACE_TYPE.FLOOR : SURFACE_TYPE.CEILING,
                worldX,
                worldY,
                isFloor ? sectorData.floorSurfaceId : sectorData.ceilingSurfaceId
            );
            if (written) stats.planeCellsWritten++;
        }
    }
}

function enqueueVisibility(sectorId, incoming, processedMasks, pendingMasks, queued, queue, stats) {
    let processed = processedMasks.get(sectorId);
    if (!processed) {
        processed = createEmptyClipMask(incoming.length);
        processedMasks.set(sectorId, processed);
    }

    let pending = pendingMasks.get(sectorId);
    if (!pending) {
        pending = createEmptyClipMask(incoming.length);
        pendingMasks.set(sectorId, pending);
    }

    let added = false;
    for (let x = 0; x < incoming.length; x++) {
        const intervals = incoming[x];
        if (!intervals?.length) continue;
        const covered = mergeIntervalLists(processed[x], pending[x]);
        const novel = subtractIntervals(intervals, covered);
        if (novel.length === 0) continue;
        for (const [start, end] of novel) addInterval(pending[x], start, end);
        added = true;
    }

    if (!added) {
        stats.portalCoverageCulled++;
        return;
    }

    if (!queued.has(sectorId)) {
        queued.add(sectorId);
        queue.push(sectorId);
    }
}

function createFullClipMask(width, height) {
    const mask = new Array(width);
    for (let x = 0; x < width; x++) mask[x] = [[0, height - 1]];
    return mask;
}

function createEmptyClipMask(width) {
    const mask = new Array(width);
    for (let x = 0; x < width; x++) mask[x] = [];
    return mask;
}

function hasVisibleCells(mask) {
    for (let x = 0; x < mask.length; x++) {
        if (mask[x]?.length) return true;
    }
    return false;
}

function mergeClipMask(target, source) {
    for (let x = 0; x < target.length; x++) {
        const intervals = source[x];
        if (!intervals?.length) continue;
        for (const [start, end] of intervals) addInterval(target[x], start, end);
    }
}

function mergeIntervalLists(a = [], b = []) {
    if (!a.length) return b;
    if (!b.length) return a;
    const all = a.concat(b).sort((x, y) => x[0] - y[0]);
    const result = [];
    for (const interval of all) addInterval(result, interval[0], interval[1]);
    return result;
}

function addInterval(intervals, start, end) {
    if (end < start) return;
    let mergedStart = start;
    let mergedEnd = end;
    let index = 0;
    while (index < intervals.length && intervals[index][1] + 1 < mergedStart) index++;
    while (index < intervals.length && intervals[index][0] <= mergedEnd + 1) {
        mergedStart = Math.min(mergedStart, intervals[index][0]);
        mergedEnd = Math.max(mergedEnd, intervals[index][1]);
        intervals.splice(index, 1);
    }
    intervals.splice(index, 0, [mergedStart, mergedEnd]);
}

function subtractIntervals(incoming, covered) {
    if (!covered?.length) return incoming.map(interval => [interval[0], interval[1]]);
    const result = [];
    for (const [start, end] of incoming) {
        let cursor = start;
        for (const [coveredStart, coveredEnd] of covered) {
            if (coveredEnd < cursor) continue;
            if (coveredStart > end) break;
            if (coveredStart > cursor) result.push([cursor, Math.min(end, coveredStart - 1)]);
            cursor = Math.max(cursor, coveredEnd + 1);
            if (cursor > end) break;
        }
        if (cursor <= end) result.push([cursor, end]);
    }
    return result;
}

function isYVisible(intervals, y) {
    if (!intervals?.length) return false;
    for (let i = 0; i < intervals.length; i++) {
        const [start, end] = intervals[i];
        if (y < start) return false;
        if (y <= end) return true;
    }
    return false;
}

function findCameraSector(x, y, sectors) {
    let boundaryCandidate = null;

    for (const sectorData of sectors.values()) {
        const bounds = sectorData.bounds;
        if (x < bounds.minX - GEOMETRY_EPSILON ||
            x > bounds.maxX + GEOMETRY_EPSILON ||
            y < bounds.minY - GEOMETRY_EPSILON ||
            y > bounds.maxY + GEOMETRY_EPSILON) continue;

        if (isInsideSector(x, y, sectorData.loops)) return sectorData;
        if (!boundaryCandidate && isOnSectorBoundary(x, y, sectorData.loops)) {
            boundaryCandidate = sectorData;
        }
    }

    // El point-in-polygon usa límites estrictos. Si el punto cae exactamente
    // sobre un borde, conservamos un sector candidato en lugar de dejar al
    // renderer sin sector de cámara durante ese frame.
    return boundaryCandidate;
}

function isOnSectorBoundary(x, y, loops) {
    const epsilonSquared = GEOMETRY_EPSILON * GEOMETRY_EPSILON;

    for (const loop of loops) {
        const points = loop.points;
        for (let i = 0; i < points.length; i++) {
            const a = points[i];
            const b = points[(i + 1) % points.length];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const lengthSquared = dx * dx + dy * dy;
            if (lengthSquared <= epsilonSquared) continue;

            const t = Math.max(0, Math.min(1,
                ((x - a.x) * dx + (y - a.y) * dy) / lengthSquared
            ));
            const closestX = a.x + t * dx;
            const closestY = a.y + t * dy;
            const offsetX = x - closestX;
            const offsetY = y - closestY;

            if (offsetX * offsetX + offsetY * offsetY <= epsilonSquared) {
                return true;
            }
        }
    }

    return false;
}

function isInsideSector(x, y, loops) {
    let inside = false;
    for (const loop of loops) {
        const points = loop.points;
        let loopInside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
            const a = points[i];
            const b = points[j];
            if ((a.y > y) !== (b.y > y)) {
                const intersectionX = ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x;
                if (x < intersectionX) loopInside = !loopInside;
            }
        }
        if (loopInside) inside = !inside;
    }
    return inside;
}

function getSectorBounds(loops) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const loop of loops) {
        for (const point of loop.points) {
            minX = Math.min(minX, point.x);
            minY = Math.min(minY, point.y);
            maxX = Math.max(maxX, point.x);
            maxY = Math.max(maxY, point.y);
        }
    }
    return { minX, minY, maxX, maxY };
}

function resetStats(stats) {
    for (const key of Object.keys(stats)) stats[key] = 0;
}
