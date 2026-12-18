/**
 * Reconstruye los contornos de los sectores a partir de la geometría
 * autoritativa del mapa.
 *
 * No modifica vertices, lines, sidedefs ni sectors.
 *
 * Devuelve:
 * {
 *   sectors: {
 *     sectorId: {
 *       loops: [
 *         {
 *           vertexIds: [],
 *           lineIds: [],
 *           points: [{ x, y }],
 *           signedArea: number
 *         }
 *       ]
 *     }
 *   }
 * }
 */
export function buildMapTopology(map) {
    const vertices = new Map(
        map.vertices.map(vertex => [vertex.id, vertex])
    );

    const sidedefs = new Map(
        map.sidedefs.map(side => [side.id, side])
    );

    const sectorEdges = new Map(
        map.sectors.map(sector => [sector.id, []])
    );

    // Construir las aristas orientadas de cada sector.
    for (const line of map.lines) {
        addSectorEdge(
            line,
            line.leftSide,
            true,
            sidedefs,
            sectorEdges
        );

        addSectorEdge(
            line,
            line.rightSide,
            false,
            sidedefs,
            sectorEdges
        );
    }

    const result = {
        sectors: {}
    };

    const errors = [];

    for (const [sectorId, edges] of sectorEdges) {
        if (edges.length === 0) {
            errors.push(
                `El sector "${sectorId}" no tiene líneas asociadas.`
            );
            continue;
        }

        try {
            result.sectors[sectorId] = {
                loops: buildSectorLoops(
                    sectorId,
                    edges,
                    vertices
                )
            };
        } catch (error) {
            errors.push(error.message);
        }
    }

    if (errors.length > 0) {
        throw new Error(
            `No se pudo reconstruir la topología:\n- ${errors.join("\n- ")}`
        );
    }

    return result;
}

/**
 * Agrega una línea al sector correspondiente.
 *
 * leftSide:  start -> end
 * rightSide: end -> start
 */
function addSectorEdge(
    line,
    sideId,
    isLeftSide,
    sidedefs,
    sectorEdges
) {
    if (sideId == null) {
        return;
    }

    const side = sidedefs.get(sideId);

    if (!side) {
        return;
    }

    const edges = sectorEdges.get(side.sector);

    if (!edges) {
        return;
    }

    edges.push({
        lineId: line.id,
        start: isLeftSide ? line.start : line.end,
        end: isLeftSide ? line.end : line.start
    });
}

/**
 * Construye todos los contornos de un sector.
 * Un sector puede tener más de un loop.
 */
function buildSectorLoops(sectorId, edges, vertices) {
    const outgoing = new Map();

    for (const edge of edges) {
        if (!outgoing.has(edge.start)) {
            outgoing.set(edge.start, []);
        }

        outgoing.get(edge.start).push(edge);
    }

    const usedEdges = new Set();
    const loops = [];

    for (const firstEdge of edges) {
        if (usedEdges.has(firstEdge.lineId)) {
            continue;
        }

        const loop = traceLoop(
            sectorId,
            firstEdge,
            outgoing,
            usedEdges,
            vertices
        );

        const points = loop.vertexIds.map(id => {
            const vertex = vertices.get(id);

            if (!vertex) {
                throw new Error(
                    `El sector "${sectorId}" utiliza el vértice inexistente "${id}".`
                );
            }

            return { x: vertex.x, y: vertex.y };
        });

        const signedArea = calculateSignedArea(points);

        if (Math.abs(signedArea) < 1e-9) {
            throw new Error(
                `El sector "${sectorId}" contiene un contorno de área cero.`
            );
        }

        loops.push({
            vertexIds: loop.vertexIds,
            lineIds: loop.lineIds,
            points,
            signedArea
        });
    }

    validateLoopIntersections(sectorId, loops);
    classifyLoops(loops);
    validateLoopOrientation(sectorId, loops);

    return loops;
}

/**
 * Comprueba que los contornos del sector no se crucen ni se toquen.
 * Dentro de un mismo loop solo se permite el contacto normal entre
 * dos segmentos consecutivos en su vértice compartido.
 */
function validateLoopIntersections(sectorId, loops) {
    for (let i = 0; i < loops.length; i++) {
        const currentLoop = loops[i];

        for (let a = 0; a < currentLoop.points.length; a++) {
            const aNext = (a + 1) % currentLoop.points.length;

            for (let j = i; j < loops.length; j++) {
                const otherLoop = loops[j];
                const startIndex = i === j ? a + 1 : 0;

                for (let b = startIndex; b < otherLoop.points.length; b++) {
                    const bNext = (b + 1) % otherLoop.points.length;

                    // Los segmentos consecutivos de un mismo loop comparten
                    // un vértice por definición. Ese contacto es válido.
                    if (i === j && areAdjacentSegments(
                        a,
                        aNext,
                        b,
                        bNext,
                        currentLoop.points.length
                    )) {
                        const relation = getSegmentRelation(
                            currentLoop.points[a],
                            currentLoop.points[aNext],
                            otherLoop.points[b],
                            otherLoop.points[bNext]
                        );

                        if (relation === "overlap" || relation === "cross") {
                            throwLoopIntersectionError(
                                sectorId,
                                currentLoop.lineIds[a],
                                otherLoop.lineIds[b],
                                relation
                            );
                        }

                        continue;
                    }

                    const relation = getSegmentRelation(
                        currentLoop.points[a],
                        currentLoop.points[aNext],
                        otherLoop.points[b],
                        otherLoop.points[bNext]
                    );

                    if (relation !== "none") {
                        throwLoopIntersectionError(
                            sectorId,
                            currentLoop.lineIds[a],
                            otherLoop.lineIds[b],
                            relation
                        );
                    }
                }
            }
        }
    }
}

function areAdjacentSegments(a, aNext, b, bNext, pointCount) {
    return (
        aNext === b ||
        bNext === a ||
        (a === 0 && bNext === pointCount - 1) ||
        (b === 0 && aNext === pointCount - 1)
    );
}

function throwLoopIntersectionError(sectorId, lineA, lineB, relation) {
    const description = relation === "overlap"
        ? "se solapan"
        : relation === "touch"
            ? "se tocan"
            : "se cruzan";

    throw new Error(
        `El sector "${sectorId}" contiene dos segmentos que ${description}: ` +
        `"${lineA}" y "${lineB}".`
    );
}

/**
 * Devuelve:
 * - "none": no hay intersección.
 * - "touch": contacto en un punto.
 * - "cross": cruce propio.
 * - "overlap": solapamiento colineal de longitud positiva.
 */
function getSegmentRelation(a, b, c, d) {
    const epsilon = 1e-9;

    const o1 = orientation(a, b, c);
    const o2 = orientation(a, b, d);
    const o3 = orientation(c, d, a);
    const o4 = orientation(c, d, b);

    const s1 = getSign(o1, epsilon);
    const s2 = getSign(o2, epsilon);
    const s3 = getSign(o3, epsilon);
    const s4 = getSign(o4, epsilon);

    if (s1 * s2 < 0 && s3 * s4 < 0) {
        return "cross";
    }

    if (s1 === 0 && s2 === 0 && s3 === 0 && s4 === 0) {
        const useX = Math.abs(a.x - b.x) >= Math.abs(a.y - b.y);
        const aMin = Math.min(useX ? a.x : a.y, useX ? b.x : b.y);
        const aMax = Math.max(useX ? a.x : a.y, useX ? b.x : b.y);
        const bMin = Math.min(useX ? c.x : c.y, useX ? d.x : d.y);
        const bMax = Math.max(useX ? c.x : c.y, useX ? d.x : d.y);

        const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);

        if (overlap > epsilon) return "overlap";
        if (overlap >= -epsilon) return "touch";

        return "none";
    }

    if (
        (s1 === 0 && isPointOnSegment(c, a, b, epsilon)) ||
        (s2 === 0 && isPointOnSegment(d, a, b, epsilon)) ||
        (s3 === 0 && isPointOnSegment(a, c, d, epsilon)) ||
        (s4 === 0 && isPointOnSegment(b, c, d, epsilon))
    ) {
        return "touch";
    }

    return "none";
}

function orientation(a, b, c) {
    return (
        (b.x - a.x) * (c.y - a.y) -
        (b.y - a.y) * (c.x - a.x)
    );
}

function getSign(value, epsilon) {
    if (value > epsilon) return 1;
    if (value < -epsilon) return -1;
    return 0;
}

function isPointOnSegment(point, a, b, epsilon) {
    return (
        point.x >= Math.min(a.x, b.x) - epsilon &&
        point.x <= Math.max(a.x, b.x) + epsilon &&
        point.y >= Math.min(a.y, b.y) - epsilon &&
        point.y <= Math.max(a.y, b.y) + epsilon
    );
}

/**
 * Verifica que la orientación coincida con la profundidad topológica.
 * Con el sector siempre a la izquierda de cada arista:
 * - profundidad par: contorno exterior/isla, área positiva.
 * - profundidad impar: hueco, área negativa.
 */
function validateLoopOrientation(sectorId, loops) {
    for (const loop of loops) {
        const expectedPositive = loop.depth % 2 === 0;
        const actualPositive = loop.signedArea > 0;

        if (expectedPositive !== actualPositive) {
            const expected = expectedPositive
                ? "antihoraria (área positiva)"
                : "horaria (área negativa)";

            throw new Error(
                `El contorno "${loop.lineIds[0]}" del sector "${sectorId}" ` +
                `tiene una orientación incompatible con su profundidad ${loop.depth}. ` +
                `Se esperaba orientación ${expected}.`
            );
        }
    }
}

/**
 * Clasifica los contornos por profundidad de anidamiento.
 * Profundidad par: outer. Profundidad impar: hole.
 * Presupone que los loops no se cruzan ni se tocan.
 */
function classifyLoops(loops) {
    for (let i = 0; i < loops.length; i++) {
        const samplePoint = loops[i].points[0];
        const containers = [];

        for (let j = 0; j < loops.length; j++) {
            if (i !== j && isPointInsidePolygon(samplePoint, loops[j].points)) {
                containers.push(j);
            }
        }

        let parentLoopIndex = null;

        if (containers.length > 0) {
            parentLoopIndex = containers.reduce((bestIndex, candidateIndex) => {
                if (bestIndex === null) return candidateIndex;

                return Math.abs(loops[candidateIndex].signedArea) <
                    Math.abs(loops[bestIndex].signedArea)
                    ? candidateIndex
                    : bestIndex;
            }, null);
        }

        loops[i].depth = containers.length;
        loops[i].type = containers.length % 2 === 0 ? "outer" : "hole";
        loops[i].parentLoopIndex = parentLoopIndex;
    }
}

/**
 * Ray casting: determina si un punto está dentro de un polígono.
 */
function isPointInsidePolygon(point, polygon) {
    let inside = false;

    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i];
        const b = polygon[j];

        if ((a.y > point.y) !== (b.y > point.y)) {
            const intersectionX =
                ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;

            if (point.x < intersectionX) inside = !inside;
        }
    }

    return inside;
}

/**
 * Recorre las aristas hasta cerrar un contorno.
 *
 * En vértices con varias salidas, elige la arista con el giro
 * horario más pequeño respecto a la dirección inversa de entrada.
 * Esto permite resolver encuentros geométricos sin depender
 * del orden de las líneas en el JSON.
 */
function traceLoop(
    sectorId,
    firstEdge,
    outgoing,
    usedEdges,
    vertices
) {
    const vertexIds = [firstEdge.start];
    const lineIds = [];

    let currentEdge = firstEdge;
    let currentVertex = firstEdge.start;

    while (true) {
        if (usedEdges.has(currentEdge.lineId)) {
            throw new Error(
                `El sector "${sectorId}" intenta reutilizar la línea "${currentEdge.lineId}".`
            );
        }

        if (currentEdge.start !== currentVertex) {
            throw new Error(
                `Conexión inconsistente en el sector "${sectorId}".`
            );
        }

        usedEdges.add(currentEdge.lineId);
        lineIds.push(currentEdge.lineId);

        currentVertex = currentEdge.end;

        if (currentVertex === firstEdge.start) {
            break;
        }

        if (vertexIds.includes(currentVertex)) {
            throw new Error(
                `El sector "${sectorId}" contiene un recorrido que se cierra sobre un vértice incorrecto: "${currentVertex}".`
            );
        }

        vertexIds.push(currentVertex);

        const candidates = (outgoing.get(currentVertex) || [])
            .filter(edge => !usedEdges.has(edge.lineId));

        if (candidates.length === 0) {
            throw new Error(
                `El contorno del sector "${sectorId}" está abierto en el vértice "${currentVertex}".`
            );
        }

        currentEdge = chooseNextEdge(
            currentEdge,
            candidates,
            vertices
        );
    }

    return { vertexIds, lineIds };
}

/**
 * Selecciona la siguiente arista según el ángulo de giro.
 */
function chooseNextEdge(previousEdge, candidates, vertices) {
    if (candidates.length === 1) {
        return candidates[0];
    }

    const previousStart = vertices.get(previousEdge.start);
    const previousEnd = vertices.get(previousEdge.end);

    const reverseAngle = Math.atan2(
        previousStart.y - previousEnd.y,
        previousStart.x - previousEnd.x
    );

    let bestEdge = null;
    let smallestTurn = Infinity;

    for (const candidate of candidates) {
        const start = vertices.get(candidate.start);
        const end = vertices.get(candidate.end);

        const angle = Math.atan2(
            end.y - start.y,
            end.x - start.x
        );

        // Diferencia angular en sentido horario.
        const clockwiseTurn = normalizeAngle(
            reverseAngle - angle
        );

        if (clockwiseTurn < smallestTurn) {
            smallestTurn = clockwiseTurn;
            bestEdge = candidate;
        }
    }

    return bestEdge;
}

function normalizeAngle(angle) {
    const fullTurn = Math.PI * 2;
    return ((angle % fullTurn) + fullTurn) % fullTurn;
}

/**
 * Área orientada mediante la fórmula del shoelace.
 * Positiva: recorrido antihorario.
 * Negativa: recorrido horario.
 */
function calculateSignedArea(points) {
    let area = 0;

    for (let i = 0; i < points.length; i++) {
        const current = points[i];
        const next = points[(i + 1) % points.length];

        area += current.x * next.y;
        area -= next.x * current.y;
    }

    return area / 2;
}
