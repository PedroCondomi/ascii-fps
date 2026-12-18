const DEFAULT_EPSILON = 1e-7;

/**
 * Construye los límites geométricos de cada subsector BSP.
 *
 * Combina:
 * - segmentos originales (o fragmentos) conservados en cada hoja;
 * - minisegs generados sobre las particiones que delimitan la hoja.
 *
 * No modifica el mapa ni el árbol BSP.
 */
export function buildBSPSubsectors(map, topology, bspTree, options = {}) {
    if (!map || !Array.isArray(map.sectors)) {
        throw new Error("No se recibió un mapa válido para construir subsectors.");
    }

    if (!topology?.sectors || !bspTree) {
        throw new Error("Se necesitan la topología y el árbol BSP para construir subsectors.");
    }

    const epsilon = options.epsilon ?? DEFAULT_EPSILON;

    if (!Number.isFinite(epsilon) || epsilon <= 0) {
        throw new Error("El epsilon de subsectors debe ser un número positivo.");
    }

    const leaves = collectLeaves(bspTree);
    const result = {
        subsectors: [],
        leaves: [],
        sectors: {},
        stats: {
            leafCount: leaves.length,
            subsectorCount: 0,
            boundarySegmentCount: 0,
            minisegCount: 0
        },
        validation: {
            passed: true,
            errors: [],
            checks: {
                overlaps: { passed: true, pairs: [] },
                coverage: { passed: true, sectors: {} },
                sharedBoundaries: { passed: true, unmatched: [] },
                sectorContainment: { passed: true, failures: [] },
                bspContainment: { passed: true, failures: [] },
                wallRepresentation: { passed: true, failures: [] }
            }
        }
    };

    for (const sector of map.sectors) {
        const sectorTopology = topology.sectors[sector.id];

        if (!sectorTopology || !Array.isArray(sectorTopology.loops)) {
            throw new Error(
                `No existe topología reconstruida para el sector "${sector.id}".`
            );
        }

        const expectedArea = sectorTopology.loops.reduce(
            (sum, loop) => sum + loop.signedArea,
            0
        );

        result.sectors[sector.id] = {
            expectedArea,
            generatedArea: 0,
            areaDifference: 0,
            subsectorCount: 0
        };
    }

    for (const { node, index } of leaves) {
        const leafId = `leaf:${index}`;
        const leafSummary = {
            id: leafId,
            depth: node.depth,
            reason: node.reason,
            partitionPath: node.partitionPath.map(step => ({
                partitionSegId: step.partitionSegId,
                partition: step.partition,
                side: step.side
            })),
            subsectorIds: [],
            boundarySegmentCount: 0,
            minisegCount: 0
        };

        for (const sector of map.sectors) {
            const sectorId = sector.id;
            const sectorLoops = topology.sectors[sectorId].loops;
            const wallSegs = node.segs.filter(seg => seg.sectorId === sectorId);

            let minisegs;
            let rings;

            try {
                minisegs = createLeafMinisegs(
                    leafId,
                    sectorId,
                    node.partitionPath,
                    sectorLoops,
                    epsilon
                );

                const boundaryEdges = [...wallSegs, ...minisegs];

                if (boundaryEdges.length === 0) {
                    continue;
                }

                rings = buildBoundaryRings(boundaryEdges, epsilon);
                validateRingGeometry(rings, sectorId, leafId, epsilon);

                const components = groupRingsIntoComponents(
                    rings,
                    sectorId,
                    leafId
                );

                for (let componentIndex = 0; componentIndex < components.length; componentIndex++) {
                    const component = components[componentIndex];
                    const outer = component.outer;
                    const holes = component.holes;

                    // Los subsectors que llegan al renderer deben ser convexos.
                    // Las regiones simples cóncavas se descomponen en triángulos;
                    // los componentes con huecos se informan explícitamente porque
                    // requieren una triangulación con puentes, no una triangulación simple.
                    if (holes.length > 0) {
                        throw new Error(
                            `La región ${leafId}/${sectorId} conserva ${holes.length} hueco(s); ` +
                            "no se puede convertir en subsectors convexos con triangulación simple."
                        );
                    }

                    const convexParts = isConvexPolygon(outer.points, epsilon)
                        ? [{ points: outer.points, edges: outer.edges, signedArea: outer.signedArea }]
                        : triangulateRing(outer, leafId, sectorId, componentIndex, epsilon);

                    for (let partIndex = 0; partIndex < convexParts.length; partIndex++) {
                        const part = convexParts[partIndex];
                        const area = part.signedArea;
                        const baseId = `subsector:${sectorId}:${index}:${componentIndex}`;
                        const subsectorId = convexParts.length === 1
                            ? baseId
                            : `${baseId}:part:${partIndex}`;

                        const subsector = {
                            id: subsectorId,
                            leafId,
                            sectorId,
                            depth: node.depth,
                            area,
                            convex: isConvexPolygon(part.points, epsilon),
                            boundarySegs: part.edges,
                            loops: [serializeRing(part, "outer")]
                        };

                        result.subsectors.push(subsector);
                        leafSummary.subsectorIds.push(subsector.id);
                        result.sectors[sectorId].generatedArea += area;
                        result.sectors[sectorId].subsectorCount++;

                        if (!subsector.convex) {
                            result.validation.errors.push(
                                `El ${subsector.id} no es convexo.`
                            );
                        }

                        leafSummary.minisegCount += part.edges.filter(edge =>
                            edge.isMiniseg && edge.source === "convex-decomposition"
                        ).length;
                        result.stats.minisegCount += part.edges.filter(edge =>
                            edge.isMiniseg && edge.source === "convex-decomposition"
                        ).length;
                    }
                }

                leafSummary.boundarySegmentCount += wallSegs.length;
                leafSummary.minisegCount += minisegs.length;
                result.stats.boundarySegmentCount += wallSegs.length;
                result.stats.minisegCount += minisegs.length;
            } catch (error) {
                result.validation.errors.push(
                    `${leafId}, sector "${sectorId}": ${error.message}`
                );
            }
        }

        result.leaves.push(leafSummary);
    }

    for (const [sectorId, sectorResult] of Object.entries(result.sectors)) {
        sectorResult.areaDifference = Math.abs(
            sectorResult.expectedArea - sectorResult.generatedArea
        );

        const tolerance = epsilon * Math.max(1, Math.abs(sectorResult.expectedArea));

        if (sectorResult.subsectorCount === 0) {
            result.validation.errors.push(
                `El sector "${sectorId}" no produjo ningún subsector.`
            );
        } else if (sectorResult.areaDifference > tolerance) {
            result.validation.errors.push(
                `El área del sector "${sectorId}" no coincide: ` +
                `esperada ${sectorResult.expectedArea}, ` +
                `generada ${sectorResult.generatedArea}.`
            );
        }
    }

    runGlobalSubsectorValidation(map, topology, result, epsilon);
    result.stats.subsectorCount = result.subsectors.length;
    result.validation.passed = result.validation.errors.length === 0;

    return result;
}

function collectLeaves(node, result = []) {
    if (node.type === "leaf") {
        result.push({ node, index: result.length });
        return result;
    }

    collectLeaves(node.front, result);
    collectLeaves(node.back, result);

    return result;
}

function createLeafMinisegs(leafId, sectorId, partitionPath, loops, epsilon) {
    const minisegs = [];

    for (let pathIndex = 0; pathIndex < partitionPath.length; pathIndex++) {
        const step = partitionPath[pathIndex];
        const partition = step.partition;
        const parameters = [];

        // Cortar la partición contra todos los límites del sector.
        for (const loop of loops) {
            for (let i = 0; i < loop.points.length; i++) {
                const a = loop.points[i];
                const b = loop.points[(i + 1) % loop.points.length];
                addLineSegmentIntersectionParameters(
                    partition,
                    a,
                    b,
                    parameters,
                    epsilon
                );
            }
        }

        // También debe cortarse donde intersecta otras particiones del camino.
        // Sin estos cortes, un intervalo puede ser válido solo parcialmente:
        // evaluar un único punto medio no permite detectar ese cambio de región.
        for (let otherIndex = 0; otherIndex < partitionPath.length; otherIndex++) {
            if (otherIndex === pathIndex) continue;
            addPartitionIntersectionParameter(
                partition,
                partitionPath[otherIndex].partition,
                parameters,
                epsilon
            );
        }

        const sorted = uniqueSorted(parameters, epsilon);

        for (let intervalIndex = 0; intervalIndex < sorted.length - 1; intervalIndex++) {
            const t0 = sorted[intervalIndex];
            const t1 = sorted[intervalIndex + 1];

            if (t1 - t0 <= epsilon) {
                continue;
            }

            const midpoint = pointOnPartition(partition, (t0 + t1) / 2);

            // Los tramos coincidentes con un linedef son paredes reales, no minisegs.
            if (isOnSectorBoundary(midpoint, loops, epsilon)) {
                continue;
            }

            if (!isInsideSector(midpoint, loops)) {
                continue;
            }

            if (!satisfiesOtherPathConstraints(midpoint, partitionPath, pathIndex, epsilon)) {
                continue;
            }

            const first = pointOnPartition(partition, t0);
            const second = pointOnPartition(partition, t1);
            const isFront = step.side === "FRONT";

            minisegs.push({
                id: `miniseg:${leafId}:${sectorId}:${pathIndex}:${intervalIndex}`,
                start: isFront ? first : second,
                end: isFront ? second : first,
                startVertexId: null,
                endVertexId: null,
                lineId: null,
                sidedefId: null,
                lineSide: null,
                sectorId,
                isMiniseg: true,
                sourcePartitionSegId: step.partitionSegId
            });
        }
    }

    return minisegs;
}


function addPartitionIntersectionParameter(partition, other, parameters, epsilon) {
    const denominator = cross(
        partition.dx,
        partition.dy,
        other.dx,
        other.dy
    );

    if (Math.abs(denominator) <= epsilon) {
        return;
    }

    const t = cross(
        other.x - partition.x,
        other.y - partition.y,
        other.dx,
        other.dy
    ) / denominator;

    if (Number.isFinite(t)) {
        parameters.push(t);
    }
}

/**
 * Descompone un contorno simple cóncavo en triángulos convexos.
 * Los segmentos del contorno se reutilizan; las diagonales nuevas son minisegs.
 */
function triangulateRing(ring, leafId, sectorId, componentIndex, epsilon) {
    const points = ring.points;
    const count = points.length;
    if (count < 3 || ring.signedArea <= epsilon) {
        throw new Error("No se puede triangular un contorno degenerado o con orientación incorrecta.");
    }

    const remaining = Array.from({ length: count }, (_, index) => index);
    const triangles = [];
    let guard = 0;

    while (remaining.length > 3 && guard++ < count * count) {
        let earPosition = -1;

        for (let position = 0; position < remaining.length; position++) {
            const previousIndex = remaining[(position - 1 + remaining.length) % remaining.length];
            const currentIndex = remaining[position];
            const nextIndex = remaining[(position + 1) % remaining.length];
            const a = points[previousIndex];
            const b = points[currentIndex];
            const c = points[nextIndex];
            const turn = cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y);

            // Un vértice colineal no forma un triángulo útil. Se retira del
            // polígono activo; sus dos segmentos originales se conservarán
            // como una cadena de borde al reconstruir la pieza final.
            if (Math.abs(turn) <= epsilon && isPointOnSegment(b, a, c, epsilon)) {
                remaining.splice(position, 1);
                earPosition = -2;
                break;
            }

            if (turn <= epsilon) continue;
            if (!isValidEar(previousIndex, currentIndex, nextIndex, remaining, points, epsilon)) {
                continue;
            }

            triangles.push([previousIndex, currentIndex, nextIndex]);
            earPosition = position;
            break;
        }

        if (earPosition === -2) continue;
        if (earPosition < 0) {
            throw new Error("No se encontró una oreja válida al descomponer un subsector cóncavo.");
        }
        remaining.splice(earPosition, 1);
    }

    if (remaining.length !== 3) {
        throw new Error("La triangulación del subsector no pudo terminar.");
    }

    const finalArea = calculateSignedArea(remaining.map(index => points[index]));
    if (finalArea <= epsilon) {
        throw new Error("La triangulación produjo un triángulo degenerado.");
    }
    triangles.push([...remaining]);

    const parts = triangles.map((indices, triangleIndex) => {
        const trianglePoints = indices.map(index => ({ ...points[index] }));
        const edges = [];

        for (let edgeIndex = 0; edgeIndex < 3; edgeIndex++) {
            const fromIndex = indices[edgeIndex];
            const toIndex = indices[(edgeIndex + 1) % 3];
            const boundaryChain = getForwardBoundaryChain(ring, fromIndex, toIndex, epsilon);

            if (boundaryChain) {
                edges.push(...boundaryChain);
            } else {
                const start = points[fromIndex];
                const end = points[toIndex];
                edges.push({
                    id: `miniseg:${leafId}:${sectorId}:decomp:${componentIndex}:${triangleIndex}:${edgeIndex}`,
                    start: { ...start },
                    end: { ...end },
                    startVertexId: null,
                    endVertexId: null,
                    lineId: null,
                    sidedefId: null,
                    lineSide: null,
                    sectorId,
                    isMiniseg: true,
                    sourcePartitionSegId: null,
                    source: "convex-decomposition"
                });
            }
        }

        return {
            points: trianglePoints,
            edges,
            signedArea: calculateSignedArea(trianglePoints)
        };
    });

    const generatedArea = parts.reduce((sum, part) => sum + part.signedArea, 0);
    const tolerance = epsilon * Math.max(1, Math.abs(ring.signedArea));
    if (Math.abs(generatedArea - ring.signedArea) > tolerance) {
        throw new Error(
            `La triangulación no conserva el área (${ring.signedArea} frente a ${generatedArea}).`
        );
    }

    return parts;
}

function isValidEar(previousIndex, currentIndex, nextIndex, remaining, points, epsilon) {
    const a = points[previousIndex];
    const b = points[currentIndex];
    const c = points[nextIndex];

    // La diagonal no puede atravesar ninguna arista no adyacente.
    for (let i = 0; i < remaining.length; i++) {
        const edgeStartIndex = remaining[i];
        const edgeEndIndex = remaining[(i + 1) % remaining.length];
        if (
            edgeStartIndex === previousIndex || edgeStartIndex === nextIndex ||
            edgeEndIndex === previousIndex || edgeEndIndex === nextIndex
        ) continue;

        if (segmentsIntersect(a, c, points[edgeStartIndex], points[edgeEndIndex], epsilon)) {
            return false;
        }
    }

    const midpoint = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
    const currentPolygon = remaining.map(index => points[index]);
    if (!isPointInsidePolygon(midpoint, currentPolygon)) return false;

    // Ningún otro vértice puede quedar dentro del triángulo ni sobre la diagonal.
    for (const index of remaining) {
        if (index === previousIndex || index === currentIndex || index === nextIndex) continue;
        const point = points[index];
        if (pointInTriangleStrict(point, a, b, c, epsilon)) return false;
        if (isPointOnSegment(point, a, c, epsilon)) return false;
    }

    return true;
}

function pointInTriangleStrict(point, a, b, c, epsilon) {
    const c1 = cross(b.x - a.x, b.y - a.y, point.x - a.x, point.y - a.y);
    const c2 = cross(c.x - b.x, c.y - b.y, point.x - b.x, point.y - b.y);
    const c3 = cross(a.x - c.x, a.y - c.y, point.x - c.x, point.y - c.y);
    return c1 > epsilon && c2 > epsilon && c3 > epsilon;
}

/**
 * Devuelve la cadena de aristas del anillo entre from y to si forma
 * el mismo tramo recto. El anillo exterior está orientado antihorariamente.
 */
function getForwardBoundaryChain(ring, fromIndex, toIndex, epsilon) {
    const count = ring.points.length;
    const chain = [];
    let index = fromIndex;
    let guard = 0;

    while (index !== toIndex && guard++ <= count) {
        chain.push(ring.edges[index]);
        index = (index + 1) % count;
    }

    if (index !== toIndex || chain.length === 0) return null;
    const start = ring.points[fromIndex];
    const end = ring.points[toIndex];

    for (let step = 1; step < chain.length; step++) {
        const point = ring.points[(fromIndex + step) % count];
        if (!isPointOnSegment(point, start, end, epsilon)) return null;
    }

    return chain;
}

function addLineSegmentIntersectionParameters(partition, a, b, parameters, epsilon) {
    const dx = partition.dx;
    const dy = partition.dy;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denominator = cross(dx, dy, ex, ey);
    const apx = a.x - partition.x;
    const apy = a.y - partition.y;

    if (Math.abs(denominator) > epsilon) {
        const t = cross(apx, apy, ex, ey) / denominator;
        const u = cross(apx, apy, dx, dy) / denominator;

        if (u >= -epsilon && u <= 1 + epsilon) {
            parameters.push(t);
        }

        return;
    }

    // Si la arista es colineal con la partición, sus dos extremos
    // delimitan el intervalo que debe excluirse de los minisegs.
    if (Math.abs(cross(apx, apy, dx, dy)) <= epsilon) {
        const lengthSquared = dx * dx + dy * dy;
        parameters.push((apx * dx + apy * dy) / lengthSquared);
        parameters.push(
            ((b.x - partition.x) * dx + (b.y - partition.y) * dy) /
            lengthSquared
        );
    }
}

function satisfiesOtherPathConstraints(point, path, skippedIndex, epsilon) {
    for (let i = 0; i < path.length; i++) {
        if (i === skippedIndex) {
            continue;
        }

        const step = path[i];
        const side = classifyPoint(point, step.partition, epsilon);

        if (side !== "COLLINEAR" && side !== step.side) {
            return false;
        }
    }

    return true;
}

function classifyPoint(point, partition, epsilon) {
    const length = Math.hypot(partition.dx, partition.dy);
    const distance = (
        partition.dx * (point.y - partition.y) -
        partition.dy * (point.x - partition.x)
    ) / length;

    if (distance > epsilon) return "FRONT";
    if (distance < -epsilon) return "BACK";
    return "COLLINEAR";
}

function pointOnPartition(partition, t) {
    return {
        x: partition.x + partition.dx * t,
        y: partition.y + partition.dy * t
    };
}

function uniqueSorted(values, epsilon) {
    values.sort((a, b) => a - b);
    const result = [];

    for (const value of values) {
        if (
            result.length === 0 ||
            Math.abs(value - result[result.length - 1]) > epsilon
        ) {
            result.push(value);
        }
    }

    return result;
}

function isInsideSector(point, loops) {
    let containingLoops = 0;

    for (const loop of loops) {
        if (isPointInsidePolygon(point, loop.points)) {
            containingLoops++;
        }
    }

    return containingLoops % 2 === 1;
}

function isOnSectorBoundary(point, loops, epsilon) {
    for (const loop of loops) {
        for (let i = 0; i < loop.points.length; i++) {
            const a = loop.points[i];
            const b = loop.points[(i + 1) % loop.points.length];

            if (isPointOnSegment(point, a, b, epsilon)) {
                return true;
            }
        }
    }

    return false;
}

function buildBoundaryRings(edges, epsilon) {
    const outgoing = new Map();
    const ids = new Set();

    for (const edge of edges) {
        if (ids.has(edge.id)) {
            throw new Error(`El límite contiene el segmento duplicado "${edge.id}".`);
        }
        ids.add(edge.id);

        if (distanceSquared(edge.start, edge.end) <= epsilon * epsilon) {
            throw new Error(`El segmento "${edge.id}" tiene longitud cero.`);
        }

        const key = pointKey(edge.start, epsilon);
        if (!outgoing.has(key)) {
            outgoing.set(key, []);
        }
        outgoing.get(key).push(edge);
    }

    const used = new Set();
    const rings = [];

    for (const firstEdge of edges) {
        if (used.has(firstEdge.id)) {
            continue;
        }

        const orderedEdges = [];
        const points = [];
        let current = firstEdge;
        const startKey = pointKey(firstEdge.start, epsilon);
        let closed = false;

        for (let guard = 0; guard <= edges.length; guard++) {
            if (used.has(current.id)) {
                if (pointKey(current.start, epsilon) === startKey) {
                    closed = true;
                    break;
                }
                throw new Error(
                    `El recorrido reutilizó el segmento "${current.id}" antes de cerrar.`
                );
            }

            used.add(current.id);
            orderedEdges.push(current);
            points.push({ x: current.start.x, y: current.start.y });

            const endKey = pointKey(current.end, epsilon);
            if (endKey === startKey) {
                closed = true;
                break;
            }

            const candidates = (outgoing.get(endKey) || [])
                .filter(edge => !used.has(edge.id));

            if (candidates.length === 0) {
                throw new Error(
                    `El contorno quedó abierto en (${current.end.x}, ${current.end.y}).`
                );
            }

            current = candidates.length === 1
                ? candidates[0]
                : chooseNextBoundaryEdge(current, candidates);
        }

        if (!closed) {
            throw new Error("No se pudo cerrar un contorno BSP; se alcanzó el límite de recorrido.");
        }

        const signedArea = calculateSignedArea(points);
        if (Math.abs(signedArea) <= epsilon) {
            throw new Error("Se encontró un contorno BSP con área cero.");
        }

        rings.push({
            points,
            edges: orderedEdges,
            signedArea
        });
    }

    if (used.size !== edges.length) {
        throw new Error("No todos los segmentos de los límites quedaron asignados a un contorno.");
    }

    return rings;
}

function chooseNextBoundaryEdge(previous, candidates) {
    const reverseAngle = Math.atan2(
        previous.start.y - previous.end.y,
        previous.start.x - previous.end.x
    );

    let best = null;
    let smallestTurn = Infinity;

    for (const candidate of candidates) {
        const angle = Math.atan2(
            candidate.end.y - candidate.start.y,
            candidate.end.x - candidate.start.x
        );
        const clockwiseTurn = normalizeAngle(reverseAngle - angle);

        if (clockwiseTurn < smallestTurn) {
            smallestTurn = clockwiseTurn;
            best = candidate;
        }
    }

    return best;
}

function validateRingGeometry(rings, sectorId, leafId, epsilon) {
    if (rings.length === 0) {
        throw new Error("No se generaron contornos.");
    }

    for (const ring of rings) {
        validateSimplePolygon(ring.points, epsilon);

        if (ring.signedArea > 0) {
            continue;
        }

        if (ring.signedArea < 0) {
            continue;
        }

        throw new Error(
            `El contorno del sector "${sectorId}" en ${leafId} tiene orientación indeterminada.`
        );
    }
}

function validateSimplePolygon(points, epsilon) {
    const count = points.length;

    for (let i = 0; i < count; i++) {
        const a = points[i];
        const b = points[(i + 1) % count];

        for (let j = i + 1; j < count; j++) {
            const adjacent =
                j === i + 1 ||
                (i === 0 && j === count - 1);

            if (adjacent) {
                continue;
            }

            const c = points[j];
            const d = points[(j + 1) % count];

            if (segmentsIntersect(a, b, c, d, epsilon)) {
                throw new Error("Un contorno BSP contiene una autointersección.");
            }
        }
    }
}

function segmentsIntersect(a, b, c, d, epsilon) {
    const o1 = cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
    const o2 = cross(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y);
    const o3 = cross(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y);
    const o4 = cross(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y);

    const s1 = sign(o1, epsilon);
    const s2 = sign(o2, epsilon);
    const s3 = sign(o3, epsilon);
    const s4 = sign(o4, epsilon);

    if (s1 * s2 < 0 && s3 * s4 < 0) {
        return true;
    }

    return (
        (s1 === 0 && isPointOnSegment(c, a, b, epsilon)) ||
        (s2 === 0 && isPointOnSegment(d, a, b, epsilon)) ||
        (s3 === 0 && isPointOnSegment(a, c, d, epsilon)) ||
        (s4 === 0 && isPointOnSegment(b, c, d, epsilon))
    );
}

function groupRingsIntoComponents(rings, sectorId, leafId) {
    const outers = rings.filter(ring => ring.signedArea > 0);
    const holes = rings.filter(ring => ring.signedArea < 0);

    if (outers.length === 0) {
        throw new Error("Hay contornos interiores sin un contorno exterior.");
    }

    const components = outers.map(outer => ({
        outer,
        holes: []
    }));

    for (const hole of holes) {
        const sample = hole.points[0];
        const containers = components
            .filter(component => isPointInsidePolygon(sample, component.outer.points))
            .sort((a, b) =>
                Math.abs(a.outer.signedArea) - Math.abs(b.outer.signedArea)
            );

        if (containers.length === 0) {
            throw new Error(
                `Un hueco del sector "${sectorId}" en ${leafId} no tiene contorno exterior.`
            );
        }

        containers[0].holes.push(hole);
    }

    return components;
}

function serializeRing(ring, type) {
    return {
        type,
        signedArea: ring.signedArea,
        points: ring.points,
        segIds: ring.edges.map(edge => edge.id)
    };
}

function isConvexPolygon(points, epsilon) {
    if (points.length < 3) {
        return false;
    }

    let direction = 0;

    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const c = points[(i + 2) % points.length];
        const value = cross(
            b.x - a.x,
            b.y - a.y,
            c.x - b.x,
            c.y - b.y
        );
        const current = sign(value, epsilon);

        if (current === 0) {
            continue;
        }

        if (direction === 0) {
            direction = current;
        } else if (direction !== current) {
            return false;
        }
    }

    return direction > 0;
}

function isPointInsidePolygon(point, polygon) {
    let inside = false;

    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i];
        const b = polygon[j];

        if ((a.y > point.y) !== (b.y > point.y)) {
            const intersectionX =
                ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;

            if (point.x < intersectionX) {
                inside = !inside;
            }
        }
    }

    return inside;
}

function isPointOnSegment(point, a, b, epsilon) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    const area = Math.abs(cross(dx, dy, point.x - a.x, point.y - a.y));

    if (area > epsilon * Math.max(1, length)) {
        return false;
    }

    const dot = (point.x - a.x) * dx + (point.y - a.y) * dy;
    return dot >= -epsilon && dot <= dx * dx + dy * dy + epsilon;
}

function pointKey(point, epsilon) {
    return `${Math.round(point.x / epsilon)},${Math.round(point.y / epsilon)}`;
}

function distanceSquared(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return dx * dx + dy * dy;
}

function calculateSignedArea(points) {
    let area = 0;

    for (let i = 0; i < points.length; i++) {
        const current = points[i];
        const next = points[(i + 1) % points.length];
        area += current.x * next.y - next.x * current.y;
    }

    return area / 2;
}

function cross(ax, ay, bx, by) {
    return ax * by - ay * bx;
}

function sign(value, epsilon) {
    if (value > epsilon) return 1;
    if (value < -epsilon) return -1;
    return 0;
}

function normalizeAngle(angle) {
    const fullTurn = Math.PI * 2;
    return ((angle % fullTurn) + fullTurn) % fullTurn;
}


/** Validaciones globales: cobertura, solapes, pertenencia y conservación de paredes. */
function runGlobalSubsectorValidation(map, topology, result, epsilon) {
    const checks = result.validation.checks;
    const bySector = new Map();
    for (const sector of map.sectors) bySector.set(sector.id, []);
    for (const subsector of result.subsectors) bySector.get(subsector.sectorId)?.push(subsector);

    // 1) Pertenencia al sector y región BSP; además, suma de áreas sin solapes = cobertura.
    for (const sector of map.sectors) {
        const items = bySector.get(sector.id) || [];
        const loops = topology.sectors[sector.id].loops;
        let overlapArea = 0;
        for (let i = 0; i < items.length; i++) {
            const polygon = items[i].loops.find(loop => loop.type === "outer")?.points || [];
            const samples = polygonSamples(polygon);
            const leaf = result.leaves.find(entry => entry.id === items[i].leafId);

            for (const point of samples) {
                if (!isInsideSectorOrBoundary(point, loops, epsilon)) {
                    checks.sectorContainment.failures.push({ subsectorId: items[i].id, point });
                }
                for (const step of leaf?.partitionPath || []) {
                    if (step.partition && !pointSatisfiesPartition(point, step.partition, step.side, epsilon)) {
                        checks.bspContainment.failures.push({ subsectorId: items[i].id, point, partitionSegId: step.partitionSegId });
                    }
                }
            }

            if (!isPolygonContainedInSector(polygon, loops, epsilon)) {
                checks.sectorContainment.failures.push({
                    subsectorId: items[i].id,
                    reason: "El contorno cruza o encierra un límite exterior/hueco del sector."
                });
            }
            for (let j = i + 1; j < items.length; j++) {
                const other = items[j].loops.find(loop => loop.type === "outer")?.points || [];
                const area = convexIntersectionArea(polygon, other, epsilon);
                if (area > epsilon * Math.max(1, Math.abs(items[i].area), Math.abs(items[j].area))) {
                    overlapArea += area;
                    checks.overlaps.pairs.push({ first: items[i].id, second: items[j].id, area });
                }
            }
        }
        const generatedArea = items.reduce((sum, item) => sum + item.area, 0);
        const expectedArea = result.sectors[sector.id].expectedArea;
        const difference = Math.abs(expectedArea - (generatedArea - overlapArea));
        const tolerance = epsilon * Math.max(1, Math.abs(expectedArea));
        checks.coverage.sectors[sector.id] = { expectedArea, generatedArea, overlapArea, uncoveredOrExcessArea: difference, passed: difference <= tolerance };
        if (difference > tolerance) result.validation.errors.push(`La cobertura del sector "${sector.id}" es incorrecta (diferencia ${difference}).`);
    }
    checks.coverage.passed = Object.values(checks.coverage.sectors).every(
        sectorCheck => sectorCheck.passed
    );

    // 2) Cada miniseg compartido debe tener su contraparte coincidente y de orientación inversa.
    const minisegs = result.subsectors.flatMap(item =>
        item.boundarySegs
            .filter(seg => seg.isMiniseg)
            .map(seg => ({ ...seg, subsectorId: item.id }))
    );

    for (let i = 0; i < minisegs.length; i++) {
        const segment = minisegs[i];
        if (!hasOppositeBoundaryCoverage(segment, minisegs, epsilon)) {
            checks.sharedBoundaries.unmatched.push({
                subsectorId: segment.subsectorId,
                segmentId: segment.id,
                start: segment.start,
                end: segment.end
            });
        }
    }

    // 3) Conservación exacta de cada pared original: intervalos de fragmentos sin huecos ni solapes.
    const vertices = new Map(map.vertices.map(vertex => [vertex.id, vertex]));
    for (const line of map.lines) {
        for (const [sideName, sideId, startId, endId] of [
            ["leftSide", line.leftSide, line.start, line.end],
            ["rightSide", line.rightSide, line.end, line.start]
        ]) {
            if (!sideId) continue;
            const sidedef = map.sidedefs.find(side => side.id === sideId);
            if (!sidedef) continue;
            const original = { start: vertices.get(startId), end: vertices.get(endId) };
            if (!original.start || !original.end) continue;
            const dx = original.end.x - original.start.x;
            const dy = original.end.y - original.start.y;
            const length = Math.hypot(dx, dy);
            const length2 = length * length;
            const fragments = result.subsectors.flatMap(item => item.boundarySegs)
                .filter(seg => !seg.isMiniseg && seg.lineId === line.id && seg.sidedefId === sideId);
            let valid = fragments.length > 0;
            const intervals = [];

            for (const seg of fragments) {
                const startCross = Math.abs(cross(dx, dy, seg.start.x - original.start.x, seg.start.y - original.start.y));
                const endCross = Math.abs(cross(dx, dy, seg.end.x - original.start.x, seg.end.y - original.start.y));
                const perpendicularTolerance = epsilon * Math.max(1, length);
                const startT = ((seg.start.x - original.start.x) * dx + (seg.start.y - original.start.y) * dy) / length2;
                const endT = ((seg.end.x - original.start.x) * dx + (seg.end.y - original.start.y) * dy) / length2;

                if (startCross / length > perpendicularTolerance || endCross / length > perpendicularTolerance) valid = false;
                if (endT <= startT + epsilon) valid = false; // debe conservar la orientación del sidedef
                intervals.push([startT, endT]);
            }

            intervals.sort((a, b) => a[0] - b[0]);
            let cursor = 0;
            for (const [start, end] of intervals) {
                if (start > cursor + epsilon || start < cursor - epsilon || end > 1 + epsilon || end <= start + epsilon) valid = false;
                cursor = Math.max(cursor, end);
            }
            if (cursor < 1 - epsilon) valid = false;
            if (!valid) checks.wallRepresentation.failures.push({ lineId: line.id, sidedefId: sideId, side: sideName, intervals });
        }
    }

    checks.overlaps.passed = checks.overlaps.pairs.length === 0;
    checks.sectorContainment.passed = checks.sectorContainment.failures.length === 0;
    checks.bspContainment.passed = checks.bspContainment.failures.length === 0;
    checks.sharedBoundaries.passed = checks.sharedBoundaries.unmatched.length === 0;
    checks.wallRepresentation.passed = checks.wallRepresentation.failures.length === 0;
    for (const [name, check] of Object.entries(checks)) {
        if (!check.passed) result.validation.errors.push(`Falló la validación global: ${name}.`);
    }
}

function pointSatisfiesPartition(point, partition, side, epsilon) {
    const d = (partition.dx * (point.y - partition.y) - partition.dy * (point.x - partition.x)) / Math.hypot(partition.dx, partition.dy);
    return side === "FRONT" ? d >= -epsilon : d <= epsilon;
}
function isInsideSectorOrBoundary(point, loops, epsilon) {
    if (loops.some(loop => loop.points.some((a, i) => isPointOnSegment(point, a, loop.points[(i + 1) % loop.points.length], epsilon)))) return true;
    return isInsideSector(point, loops);
}
function polygonSamples(points) {
    if (points.length < 3) return points;
    const samples = points.map(point => ({ ...point }));
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        samples.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    }
    samples.push(polygonCentroid(points));
    return samples;
}

// Centroide geométrico (ponderado por área), no promedio de vértices.
function polygonCentroid(points) {
    let twiceArea = 0;
    let x = 0;
    let y = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const factor = a.x * b.y - b.x * a.y;
        twiceArea += factor;
        x += (a.x + b.x) * factor;
        y += (a.y + b.y) * factor;
    }
    if (Math.abs(twiceArea) <= 1e-12) return { x: 0, y: 0 };
    return { x: x / (3 * twiceArea), y: y / (3 * twiceArea) };
}

function isPolygonContainedInSector(polygon, loops, epsilon) {
    if (polygon.length < 3) return false;

    // Un vértice del contorno del sector estrictamente dentro del subsector
    // indica que el subsector ha encerrado una concavidad o un hueco.
    for (const loop of loops) {
        for (const point of loop.points) {
            if (isPointStrictlyInsidePolygon(point, polygon, epsilon)) return false;
        }

        // Un cruce propio entre los límites indica salida del sector o
        // intersección con un hueco. Los contactos en vértices se permiten.
        for (let i = 0; i < polygon.length; i++) {
            const a = polygon[i];
            const b = polygon[(i + 1) % polygon.length];
            for (let j = 0; j < loop.points.length; j++) {
                const c = loop.points[j];
                const d = loop.points[(j + 1) % loop.points.length];
                if (segmentsProperlyCross(a, b, c, d, epsilon)) return false;
            }
        }
    }

    return polygonSamples(polygon).every(point => isInsideSectorOrBoundary(point, loops, epsilon));
}

function isPointStrictlyInsidePolygon(point, polygon, epsilon) {
    for (let i = 0; i < polygon.length; i++) {
        if (isPointOnSegment(point, polygon[i], polygon[(i + 1) % polygon.length], epsilon)) return false;
    }
    return isPointInsidePolygon(point, polygon);
}

function segmentsProperlyCross(a, b, c, d, epsilon) {
    const o1 = cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
    const o2 = cross(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y);
    const o3 = cross(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y);
    const o4 = cross(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y);
    return ((o1 > epsilon && o2 < -epsilon) || (o1 < -epsilon && o2 > epsilon)) &&
        ((o3 > epsilon && o4 < -epsilon) || (o3 < -epsilon && o4 > epsilon));
}

function hasOppositeBoundaryCoverage(target, allSegments, epsilon) {
    const dx = target.end.x - target.start.x;
    const dy = target.end.y - target.start.y;
    const length = Math.hypot(dx, dy);
    if (length <= epsilon) return false;

    const intervals = [];
    for (const candidate of allSegments) {
        if (candidate.id === target.id || candidate.subsectorId === target.subsectorId || candidate.sectorId !== target.sectorId) continue;
        const cdx = candidate.end.x - candidate.start.x;
        const cdy = candidate.end.y - candidate.start.y;
        if (dx * cdx + dy * cdy >= -epsilon * length * Math.hypot(cdx, cdy)) continue;

        const startDistance = Math.abs(cross(dx, dy, candidate.start.x - target.start.x, candidate.start.y - target.start.y)) / length;
        const endDistance = Math.abs(cross(dx, dy, candidate.end.x - target.start.x, candidate.end.y - target.start.y)) / length;
        if (startDistance > epsilon || endDistance > epsilon) continue;

        const project = point => ((point.x - target.start.x) * dx + (point.y - target.start.y) * dy) / (length * length);
        const t0 = project(candidate.start);
        const t1 = project(candidate.end);
        const lo = Math.max(0, Math.min(t0, t1));
        const hi = Math.min(1, Math.max(t0, t1));
        if (hi > lo + epsilon / length) intervals.push([lo, hi]);
    }

    intervals.sort((a, b) => a[0] - b[0]);
    let cursor = 0;
    const parameterTolerance = epsilon / length;
    for (const [start, end] of intervals) {
        if (start > cursor + parameterTolerance) return false;
        cursor = Math.max(cursor, end);
        if (cursor >= 1 - parameterTolerance) return true;
    }
    return cursor >= 1 - parameterTolerance;
}
function convexIntersectionArea(subject, clip, epsilon) {
    if (subject.length < 3 || clip.length < 3) return 0;
    let output = subject.map(p => ({ ...p }));
    const orientation = calculateSignedArea(clip) >= 0 ? 1 : -1;
    for (let i = 0; i < clip.length; i++) {
        const a = clip[i], b = clip[(i + 1) % clip.length], input = output; output = [];
        if (!input.length) break;
        for (let j = 0; j < input.length; j++) {
            const current = input[j], previous = input[(j + input.length - 1) % input.length];
            const dc = orientation * cross(b.x - a.x, b.y - a.y, current.x - a.x, current.y - a.y);
            const dp = orientation * cross(b.x - a.x, b.y - a.y, previous.x - a.x, previous.y - a.y);
            const cin = dc >= -epsilon, pin = dp >= -epsilon;
            if (cin !== pin) {
                const t = dp / (dp - dc);
                output.push({ x: previous.x + t * (current.x - previous.x), y: previous.y + t * (current.y - previous.y) });
            }
            if (cin) output.push(current);
        }
    }
    return output.length >= 3 ? Math.abs(calculateSignedArea(output)) : 0;
}
