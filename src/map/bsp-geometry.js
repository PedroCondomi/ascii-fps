const EPSILON = 1e-9;

export const BSP_SIDE = {
    FRONT: "FRONT",
    BACK: "BACK",
    COLLINEAR: "COLLINEAR",
    SPANNING: "SPANNING"
};

export const BSP_CONFIG = {
    maxDepth: 64,
    splitCost: 8,
    minSegsToSplit: 2
};

/**
 * Genera los segmentos iniciales a partir de las líneas originales.
 *
 * Una línea con dos sidedefs genera dos segmentos orientados:
 * - leftSide: start -> end
 * - rightSide: end -> start
 */
export function createInitialSegs(map) {
    const vertices = new Map(
        map.vertices.map(vertex => [vertex.id, vertex])
    );

    const sidedefs = new Map(
        map.sidedefs.map(side => [side.id, side])
    );

    const segs = [];

    for (const line of map.lines) {
        if (line.leftSide != null) {
            segs.push(
                createSeg(line, "left", line.leftSide, vertices, sidedefs)
            );
        }

        if (line.rightSide != null) {
            segs.push(
                createSeg(line, "right", line.rightSide, vertices, sidedefs)
            );
        }
    }

    return segs;
}

function createSeg(line, lineSide, sidedefId, vertices, sidedefs) {
    const sidedef = sidedefs.get(sidedefId);

    if (!sidedef) {
        throw new Error(
            `El seg de la línea "${line.id}" referencia un sidedef inexistente.`
        );
    }

    const forward = lineSide === "left";

    const startId = forward ? line.start : line.end;
    const endId = forward ? line.end : line.start;

    const startVertex = vertices.get(startId);
    const endVertex = vertices.get(endId);

    if (!startVertex || !endVertex) {
        throw new Error(
            `La línea "${line.id}" referencia vértices inexistentes.`
        );
    }

    return {
        id: `seg:${line.id}:${sidedefId}`,

        start: {
            x: startVertex.x,
            y: startVertex.y
        },

        end: {
            x: endVertex.x,
            y: endVertex.y
        },

        startVertexId: startId,
        endVertexId: endId,

        lineId: line.id,
        sidedefId,
        lineSide,
        sectorId: sidedef.sector,

        isMiniseg: false
    };
}

/**
 * Clasifica un punto respecto de una partición.
 *
 * La partición se define mediante:
 * - x, y: punto por el que pasa.
 * - dx, dy: dirección de la línea.
 *
 * FRONT: distancia positiva.
 * BACK: distancia negativa.
 * COLLINEAR: sobre la partición.
 */
export function classifyPointAgainstPartition(
    point,
    partition,
    epsilon = EPSILON
) {
    validatePartition(partition);

    const length = Math.hypot(partition.dx, partition.dy);

    const signedDistance = (
        partition.dx * (point.y - partition.y) -
        partition.dy * (point.x - partition.x)
    ) / length;

    if (signedDistance > epsilon) {
        return BSP_SIDE.FRONT;
    }

    if (signedDistance < -epsilon) {
        return BSP_SIDE.BACK;
    }

    return BSP_SIDE.COLLINEAR;
}

/**
 * Clasifica un segmento según la posición de sus extremos.
 */
export function classifySegAgainstPartition(
    seg,
    partition,
    epsilon = EPSILON
) {
    const startSide = classifyPointAgainstPartition(
        seg.start,
        partition,
        epsilon
    );

    const endSide = classifyPointAgainstPartition(
        seg.end,
        partition,
        epsilon
    );

    if (
        startSide === BSP_SIDE.COLLINEAR &&
        endSide === BSP_SIDE.COLLINEAR
    ) {
        return BSP_SIDE.COLLINEAR;
    }

    if (
        startSide !== BSP_SIDE.BACK &&
        endSide !== BSP_SIDE.BACK
    ) {
        return BSP_SIDE.FRONT;
    }

    if (
        startSide !== BSP_SIDE.FRONT &&
        endSide !== BSP_SIDE.FRONT
    ) {
        return BSP_SIDE.BACK;
    }

    return BSP_SIDE.SPANNING;
}


/**
 * Divide un segmento que atraviesa una partición.
 *
 * Devuelve dos segmentos:
 * - uno perteneciente a FRONT
 * - otro perteneciente a BACK
 *
 * Conserva la dirección y las referencias originales.
 */
export function splitSegByPartition(
    seg,
    partition,
    epsilon = EPSILON
) {
    const classification = classifySegAgainstPartition(
        seg,
        partition,
        epsilon
    );

    if (classification !== BSP_SIDE.SPANNING) {
        throw new Error(
            `El segmento "${seg.id}" no atraviesa la partición. ` +
            `Clasificación recibida: ${classification}.`
        );
    }

    const startDistance =
        partition.dx * (seg.start.y - partition.y) -
        partition.dy * (seg.start.x - partition.x);

    const endDistance =
        partition.dx * (seg.end.y - partition.y) -
        partition.dy * (seg.end.x - partition.x);

    const t = startDistance / (startDistance - endDistance);

    const intersection = {
        x: seg.start.x + t * (seg.end.x - seg.start.x),
        y: seg.start.y + t * (seg.end.y - seg.start.y)
    };

    const intersectionPoint = {
        x: intersection.x,
        y: intersection.y
    };

    const intersectionVertexId = null;

    const startSide = classifyPointAgainstPartition(
        seg.start,
        partition,
        epsilon
    );

    let front;
    let back;

    if (startSide === BSP_SIDE.FRONT) {
        front = {
            ...seg,
            id: `${seg.id}:front`,
            start: { ...seg.start },
            end: intersectionPoint,
            startVertexId: seg.startVertexId,
            endVertexId: intersectionVertexId
        };

        back = {
            ...seg,
            id: `${seg.id}:back`,
            start: { ...intersectionPoint },
            end: { ...seg.end },
            startVertexId: intersectionVertexId,
            endVertexId: seg.endVertexId
        };
    } else {
        back = {
            ...seg,
            id: `${seg.id}:back`,
            start: { ...seg.start },
            end: intersectionPoint,
            startVertexId: seg.startVertexId,
            endVertexId: intersectionVertexId
        };

        front = {
            ...seg,
            id: `${seg.id}:front`,
            start: { ...intersectionPoint },
            end: { ...seg.end },
            startVertexId: intersectionVertexId,
            endVertexId: seg.endVertexId
        };
    }

    return {
        front,
        back,
        intersection
    };
}


function validatePartition(partition) {
    if (
        !partition ||
        !Number.isFinite(partition.x) ||
        !Number.isFinite(partition.y) ||
        !Number.isFinite(partition.dx) ||
        !Number.isFinite(partition.dy) ||
        (partition.dx === 0 && partition.dy === 0)
    ) {
        throw new Error("La partición BSP no es válida.");
    }
}


/**
 * Evalúa una partición candidata utilizando todos los segmentos.
 */
export function evaluatePartition(
    segs,
    partitionSeg,
    splitCost = 8
) {
    const partition = {
        x: partitionSeg.start.x,
        y: partitionSeg.start.y,
        dx: partitionSeg.end.x - partitionSeg.start.x,
        dy: partitionSeg.end.y - partitionSeg.start.y,
        sourceSegId: partitionSeg.id
    };

    let frontCount = 0;
    let backCount = 0;
    let spanningCount = 0;
    let collinearCount = 0;

    for (const seg of segs) {
        const classification = classifySegAgainstPartition(
            seg,
            partition
        );

        switch (classification) {
            case BSP_SIDE.FRONT:
                frontCount++;
                break;

            case BSP_SIDE.BACK:
                backCount++;
                break;

            case BSP_SIDE.SPANNING:
                spanningCount++;
                break;

            case BSP_SIDE.COLLINEAR:
                collinearCount++;
                break;
        }
    }

    // Descartar particiones que no separan la geometría.
    if (frontCount === 0 || backCount === 0) {
        return null;
    }

    const balanceCost = Math.abs(frontCount - backCount);
    const score = spanningCount * splitCost + balanceCost;

    return {
        partition,
        frontCount,
        backCount,
        spanningCount,
        collinearCount,
        balanceCost,
        score
    };
}

/**
 * Busca la partición con menor puntuación.
 */
export function chooseBestPartition(
    segs,
    splitCost = 8
) {
    if (!Array.isArray(segs) || segs.length === 0) {
        throw new Error(
            "No hay segmentos para evaluar particiones BSP."
        );
    }

    let bestResult = null;

    for (const candidate of segs) {
        const result = evaluatePartition(
            segs,
            candidate,
            splitCost
        );

        // Los candidatos inválidos se ignoran.
        if (result === null) {
            continue;
        }

        if (
            bestResult === null ||
            result.score < bestResult.score
        ) {
            bestResult = result;
        }
    }

    return bestResult;
}


/**
 * Distribuye los segmentos según una partición elegida.
 *
 * El segmento que define la partición se conserva en el nodo,
 * no se agrega a FRONT ni a BACK.
 *
 * Los segmentos SPANNING se dividen en dos.
 * Los segmentos COLLINEAR adicionales se conservan por separado.
 */

export function partitionSegs(segs, partitionResult, ownedSegs = []) {
    if (!Array.isArray(segs) || segs.length === 0) {
        throw new Error(
            "No hay segmentos candidatos para distribuir en el nodo BSP."
        );
    }

    if (!Array.isArray(ownedSegs)) {
        throw new Error(
            "Los segmentos asignados deben ser un array."
        );
    }

    if (!partitionResult) {
        throw new Error(
            "No se recibió una partición BSP válida."
        );
    }

    const partition = partitionResult.partition;
    validatePartition(partition);

    const partitionSeg = segs.find(
        seg => seg.id === partition.sourceSegId
    );

    if (!partitionSeg) {
        throw new Error(
            `No se encontró el segmento particionador "${partition.sourceSegId}".`
        );
    }

    const frontSegs = [];
    const backSegs = [];

    const frontOwnedSegs = [];
    const backOwnedSegs = [];

    let spanningCount = 0;
    let ownedSpanningCount = 0;
    let collinearCount = 0;

    // El particionador deja de ser candidato,
    // pero se conserva como geometría de FRONT.
    frontOwnedSegs.push(partitionSeg);

    // Distribuir los segmentos candidatos restantes.
    for (const seg of segs) {
        if (seg.id === partitionSeg.id) {
            continue;
        }

        const classification = classifySegAgainstPartition(
            seg,
            partition
        );

        switch (classification) {
            case BSP_SIDE.FRONT:
                frontSegs.push(seg);
                break;

            case BSP_SIDE.BACK:
                backSegs.push(seg);
                break;

            case BSP_SIDE.SPANNING: {
                const split = splitSegByPartition(seg, partition);

                frontSegs.push(split.front);
                backSegs.push(split.back);

                spanningCount++;
                break;
            }

            case BSP_SIDE.COLLINEAR: {
                const direction =
                    (seg.end.x - seg.start.x) * partition.dx +
                    (seg.end.y - seg.start.y) * partition.dy;

                if (direction >= 0) {
                    frontOwnedSegs.push(seg);
                } else {
                    backOwnedSegs.push(seg);
                }

                collinearCount++;
                break;
            }
        }
    }

    // Redistribuir también la geometría que ya estaba asignada
    // por particiones anteriores.
    for (const seg of ownedSegs) {
        const classification = classifySegAgainstPartition(
            seg,
            partition
        );

        switch (classification) {
            case BSP_SIDE.FRONT:
                frontOwnedSegs.push(seg);
                break;

            case BSP_SIDE.BACK:
                backOwnedSegs.push(seg);
                break;

            case BSP_SIDE.SPANNING: {
                const split = splitSegByPartition(seg, partition);

                frontOwnedSegs.push(split.front);
                backOwnedSegs.push(split.back);

                ownedSpanningCount++;
                break;
            }

            case BSP_SIDE.COLLINEAR: {
                const direction =
                    (seg.end.x - seg.start.x) * partition.dx +
                    (seg.end.y - seg.start.y) * partition.dy;

                if (direction >= 0) {
                    frontOwnedSegs.push(seg);
                } else {
                    backOwnedSegs.push(seg);
                }

                break;
            }
        }
    }

    return {
        type: "node",

        partition,
        partitionSeg,

        frontSegs,
        backSegs,

        frontOwnedSegs,
        backOwnedSegs,

        stats: {
            originalSegs: segs.length,
            ownedSegs: ownedSegs.length,
            frontSegs: frontSegs.length,
            backSegs: backSegs.length,
            spanningSegs: spanningCount,
            ownedSpanningSegs: ownedSpanningCount,
            collinearSegs: collinearCount
        }
    };
}



/**
 * Construye recursivamente el árbol BSP.
 *
 * Las hojas conservan sus segmentos pendientes de formar
 * subsectors. No se consideran subsectors validados todavía.
 */
export function buildBSP(segs, config = {}) {
    if (!Array.isArray(segs)) {
        throw new Error(
            "La geometría BSP debe ser un array de segmentos."
        );
    }

    const settings = {
        ...BSP_CONFIG,
        ...config
    };

    if (
        !Number.isInteger(settings.maxDepth) ||
        settings.maxDepth < 0 ||
        !Number.isInteger(settings.minSegsToSplit) ||
        settings.minSegsToSplit < 1 ||
        !Number.isFinite(settings.splitCost) ||
        settings.splitCost < 0
    ) {
        throw new Error("La configuración BSP no es válida.");
    }

    return buildBSPRecursive(segs, 0, settings, [], []);
}


function buildBSPRecursive(
    segs,
    depth,
    config,
    ownedSegs = [],
    partitionPath = []
) {
    // Una región sin geometría candidata termina en una hoja.
    if (segs.length === 0) {
        return createLeaf(ownedSegs, depth, "no-candidate-segments", partitionPath);
    }

    // Protección contra una profundidad excesiva.
    if (depth >= config.maxDepth) {
        return createLeaf(
            [...ownedSegs, ...segs],
            depth,
            "max-depth-reached",
            partitionPath
        );
    }

    const bestPartition = chooseBestPartition(
        segs,
        config.splitCost
    );

    // No se encontró una partición válida.
    if (!bestPartition) {
        return createLeaf(
            [...ownedSegs, ...segs],
            depth,
            "no-valid-partition",
            partitionPath
        );
    }

    const partitioned = partitionSegs(
        segs,
        bestPartition,
        ownedSegs
    );

    // Ambos lados deben reducir la cantidad de candidatos.
    if (
        partitioned.frontSegs.length >= segs.length ||
        partitioned.backSegs.length >= segs.length
    ) {
        return createLeaf(
            [...ownedSegs, ...segs],
            depth,
            "no-progress",
            partitionPath
        );
    }

    const node = {
        type: "node",
        depth,

        partition: partitioned.partition,
        partitionSeg: partitioned.partitionSeg,
        partitionSegId: partitioned.partitionSeg.id,

        stats: partitioned.stats,

        front: null,
        back: null
    };

    node.front = buildBSPRecursive(
        partitioned.frontSegs,
        depth + 1,
        config,
        partitioned.frontOwnedSegs,
        [
            ...partitionPath,
            {
                partitionSegId: partitioned.partitionSeg.id,
                partition: partitioned.partition,
                side: BSP_SIDE.FRONT
            }
        ]
    );

    node.back = buildBSPRecursive(
        partitioned.backSegs,
        depth + 1,
        config,
        partitioned.backOwnedSegs,
        [
            ...partitionPath,
            {
                partitionSegId: partitioned.partitionSeg.id,
                partition: partitioned.partition,
                side: BSP_SIDE.BACK
            }
        ]
    );

    return node;
}

/**
 * Crea una hoja con toda la geometría asignada a su región.
 */
function createLeaf(segs, depth, reason, partitionPath = []) {
    return {
        type: "leaf",
        depth,
        reason,
        partitionPath,
        segs
    };
}
