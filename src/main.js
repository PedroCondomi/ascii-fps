import { loadMap } from "./map/map-loader.js";
import { buildMapTopology } from "./map/map-topology.js";
import { buildBSPSubsectors } from "./map/bsp-subsectors.js";
import { createBSPDebugView } from "./debug/bsp-debug-view.js";
import { createPerformanceProfiler } from "./debug/performance-profiler.js";
import { createAsciiCanvasOutput } from "./render/ascii-canvas-output.js";
import { loadAsciiTextures } from "./render/ascii-texture-loader.js";
import { createRenderer25D } from "./render/renderer-2.5d.js";
import { createPlayerController } from "./player/player-controller.js";

import {
    createInitialSegs,
    buildBSP,
    BSP_CONFIG
} from "./map/bsp-geometry.js";

const output = document.querySelector("#output");

const PLAYER_LIGHT_CONFIG = Object.freeze({
    heightOffset: 0.2,
    radius: 7,
    intensity: 0.8,
    color: "#FFFFFF",
    shadows: true
});

/**
 * Genera una versión resumida del árbol BSP.
 */
function summarizeBSP(node) {
    if (node.type === "leaf") {
        return {
            type: "leaf",
            depth: node.depth,
            reason: node.reason,
            partitionPath: node.partitionPath.map(step => ({
                partitionSegId: step.partitionSegId,
                side: step.side
            })),
            segCount: node.segs.length,
            segIds: node.segs.map(seg => seg.id)
        };
    }

    return {
        type: "node",
        depth: node.depth,
        partitionSegId: node.partitionSegId,
        stats: node.stats,
        front: summarizeBSP(node.front),
        back: summarizeBSP(node.back)
    };
}


function collectLeafSegs(node, result = []) {
    if (node.type === "leaf") {
        result.push(...node.segs);
        return result;
    }

    collectLeafSegs(node.front, result);
    collectLeafSegs(node.back, result);

    return result;
}

function getSegmentLength(seg) {
    return Math.hypot(
        seg.end.x - seg.start.x,
        seg.end.y - seg.start.y
    );
}

function auditBSPGeometry(initialSegs, bspTree, epsilon = 1e-7) {
    const leafSegs = collectLeafSegs(bspTree);

    const duplicateIds = [];
    const seenIds = new Set();

    for (const seg of leafSegs) {
        if (seenIds.has(seg.id)) {
            duplicateIds.push(seg.id);
        }

        seenIds.add(seg.id);
    }

    const segmentResults = initialSegs.map(original => {
        const dx = original.end.x - original.start.x;
        const dy = original.end.y - original.start.y;
        const lengthSquared = dx * dx + dy * dy;
        const originalLength = Math.sqrt(lengthSquared);

        const fragments = leafSegs.filter(
            seg =>
                seg.id === original.id ||
                seg.id.startsWith(`${original.id}:`)
        );

        const intervals = [];
        const invalidFragments = [];

        for (const fragment of fragments) {
            const fragmentLength = getSegmentLength(fragment);

            if (fragmentLength <= epsilon) {
                invalidFragments.push({
                    id: fragment.id,
                    reason: "degenerate"
                });
                continue;
            }

            // Proyectar los extremos sobre el segmento original.
            const project = point => (
                (point.x - original.start.x) * dx +
                (point.y - original.start.y) * dy
            ) / lengthSquared;

            const t1 = project(fragment.start);
            const t2 = project(fragment.end);

            // Comprobar que los extremos estén sobre la línea original.
            const cross1 =
                dx * (fragment.start.y - original.start.y) -
                dy * (fragment.start.x - original.start.x);

            const cross2 =
                dx * (fragment.end.y - original.start.y) -
                dy * (fragment.end.x - original.start.x);

            const distance1 = Math.abs(cross1) / originalLength;
            const distance2 = Math.abs(cross2) / originalLength;

            if (
                distance1 > epsilon ||
                distance2 > epsilon ||
                Math.min(t1, t2) < -epsilon ||
                Math.max(t1, t2) > 1 + epsilon
            ) {
                invalidFragments.push({
                    id: fragment.id,
                    reason: "outside-original-segment"
                });
                continue;
            }

            intervals.push({
                id: fragment.id,
                start: Math.min(t1, t2),
                end: Math.max(t1, t2),
                length: fragmentLength
            });
        }

        intervals.sort((a, b) => a.start - b.start);

        let gaps = [];
        let overlaps = [];

        if (intervals.length > 0) {
            if (intervals[0].start > epsilon) {
                gaps.push({
                    from: 0,
                    to: intervals[0].start
                });
            }

            for (let i = 1; i < intervals.length; i++) {
                const previous = intervals[i - 1];
                const current = intervals[i];

                if (current.start > previous.end + epsilon) {
                    gaps.push({
                        from: previous.end,
                        to: current.start
                    });
                } else if (current.start < previous.end - epsilon) {
                    overlaps.push({
                        from: current.start,
                        to: Math.min(previous.end, current.end)
                    });
                }
            }

            const last = intervals[intervals.length - 1];

            if (last.end < 1 - epsilon) {
                gaps.push({
                    from: last.end,
                    to: 1
                });
            }
        }

        const fragmentLengthSum = intervals.reduce(
            (sum, interval) => sum + interval.length,
            0
        );

        return {
            originalId: original.id,
            originalLength,
            fragmentCount: fragments.length,
            fragmentLengthSum,
            lengthDifference: Math.abs(
                originalLength - fragmentLengthSum
            ),
            gaps,
            overlaps,
            invalidFragments,
            conserved:
                fragments.length > 0 &&
                gaps.length === 0 &&
                overlaps.length === 0 &&
                invalidFragments.length === 0 &&
                Math.abs(originalLength - fragmentLengthSum) <= epsilon
        };
    });

    const missingSegments = segmentResults
        .filter(result => result.fragmentCount === 0)
        .map(result => result.originalId);

    const failedSegments = segmentResults.filter(
        result => !result.conserved
    );

    return {
        initialSegmentCount: initialSegs.length,
        leafSegmentCount: leafSegs.length,
        duplicateIds,
        missingSegments,
        failedSegments,
        segments: segmentResults,
        passed:
            duplicateIds.length === 0 &&
            missingSegments.length === 0 &&
            failedSegments.length === 0
    };
}


/**
 * Recorre el árbol y recopila estadísticas generales.
 */
function collectBSPStats(node, stats = {
    nodes: 0,
    leaves: 0,
    leafSegments: 0,
    maxDepth: 0
}) {
    stats.maxDepth = Math.max(stats.maxDepth, node.depth);

    if (node.type === "leaf") {
        stats.leaves++;
        stats.leafSegments += node.segs.length;
        return stats;
    }

    stats.nodes++;

    collectBSPStats(node.front, stats);
    collectBSPStats(node.back, stats);

    return stats;
}

async function initialize() {
    try {
        // 1. Cargar y validar el mapa. Permite seleccionar casos de prueba
        // sin modificar el código: index.html?map=test1.json
        const params = new URLSearchParams(window.location.search);
        const requestedMap = params.get("map");
        const allowedMaps = new Set([
            "test-map.json",
            "test1.json",
            "test2.json",
            "test3.json",
            "portal-clipping-test.json",
            "complex.json",
            "stresstest.json",
            "stairs-test.json"
        ]);
        const mapFile = allowedMaps.has(requestedMap) ? requestedMap : "test-map.json";
        const map = await loadMap(`./maps/${mapFile}`);
        const textureLibrary = await loadAsciiTextures(map.materials);

        const summary = {
            name: map.name,
            version: map.version,
            vertices: map.vertices.length,
            lines: map.lines.length,
            sidedefs: map.sidedefs.length,
            sectors: map.sectors.length,
            materials: map.materials.length,
            textures: textureLibrary.size,
            entities: map.entities.length
        };

        // 2. Reconstruir la topología.
        const topology = buildMapTopology(map);

        console.log("Topología reconstruida:", topology);

        // 3. Generar los segmentos iniciales.
        const initialSegs = createInitialSegs(map);

        console.log("Segmentos BSP iniciales:", initialSegs);

        // 4. Construir el árbol BSP.
        const bspTree = buildBSP(initialSegs);

        console.log("Árbol BSP completo:", bspTree);
        console.log("Configuración BSP:", BSP_CONFIG);

        const audit = auditBSPGeometry(initialSegs, bspTree);

        console.log("Auditoría de conservación BSP:", audit);
        console.log(
            audit.passed
                ? "CONSERVACIÓN BSP: OK"
                : "CONSERVACIÓN BSP: ERROR"
        );

        // 5. Generar resúmenes.
        const bspSummary = summarizeBSP(bspTree);
        const bspStats = collectBSPStats(bspTree);

        // 6. Construir los límites cerrados de cada subsector.
        const subsectorGeometry = buildBSPSubsectors(
            map,
            topology,
            bspTree
        );

        console.log("Resumen del árbol BSP:", bspSummary);
        console.log("Estadísticas BSP:", bspStats);
        console.log("Geometría completa de subsectors:", subsectorGeometry);
        console.log("Validación de subsectors:", subsectorGeometry.validation);

        // 7. Preparar salida ASCII y jugador de prueba.
        const canvasOutput = createAsciiCanvasOutput(
            document.querySelector("#ascii-screen"),
            { columns: 120, rows: 42, fontSize: 24 }
        );

        const renderer = createRenderer25D(
            map, topology, bspTree, subsectorGeometry,
            { width: canvasOutput.columns, height: canvasOutput.rows, cellAspect: canvasOutput.aspectRatio },
            textureLibrary
        );

        // Posición inicial del jugador
        const initialCamera = { x: 10, y: 15, z: 1.6, angle: 0.7, fov: Math.PI / 3, pitch: 0 };

        const player = createPlayerController({
            map,
            topology,
            initialCamera
        });

        // Luz tenue, blanca y sin sombras para probar superficies; acompaña al jugador.
        // Su radio e intensidad se ajustan en PLAYER_LIGHT_CONFIG.
        // Se registra una sola vez; en cada frame solo se actualiza su posición.
        // Si el mapa ya usa las 32 luces admitidas, la luz de prueba se omite.
        const playerLightIndex = renderer.lightCount < 32
            ? renderer.addLight({
                x: initialCamera.x,
                y: initialCamera.y,
                z: initialCamera.z + PLAYER_LIGHT_CONFIG.heightOffset,
                radius: PLAYER_LIGHT_CONFIG.radius,
                intensity: PLAYER_LIGHT_CONFIG.intensity,
                color: PLAYER_LIGHT_CONFIG.color,
                shadows: PLAYER_LIGHT_CONFIG.shadows
            })
            : null;

        document.querySelector("#controls-info").textContent =
            "WASD: mover · Q/E o ←/→: girar · Mouse: mirar arriba/abajo y lados · R/F: subir/bajar · Shift: correr · Click en la vista: capturar mouse · Esc: liberar";

        const renderInfo = document.querySelector("#render-info");
        let previousTime = 0;
        let lastInfoUpdate = 0;
        const debugContainer = document.querySelector("#bsp-debug-container");
        const debugView = createBSPDebugView(debugContainer, { map, bspTree, subsectorGeometry });
        const profiler = createPerformanceProfiler(document.querySelector("#performance-profiler"));
        function renderLoop(timestamp) {
            const frameTime = previousTime === 0 ? 0 : timestamp - previousTime;
            const dt = Math.min(frameTime / 1000, 0.05);
            previousTime = timestamp;

            let started = performance.now();
            player.update(dt);
            const playerMs = performance.now() - started;

            const camera = player.getCamera();
            started = performance.now();
            if (playerLightIndex !== null) {
                renderer.updateLightPosition(
                    playerLightIndex,
                    camera.x,
                    camera.y,
                    camera.z + PLAYER_LIGHT_CONFIG.heightOffset
                );
            }
            const result = renderer.render(camera);
            const rendererMs = performance.now() - started;

            started = performance.now();
            canvasOutput.draw(result.frame);
            const canvasMs = performance.now() - started;

            profiler.update(timestamp, {
                frameTime, playerMs, rendererMs, canvasMs,
                stats: result.stats,
                cameraSectorId: result.cameraSectorId
            });

            if (timestamp - lastInfoUpdate > 150) {
                debugView.updatePlayer(camera, result.cameraSectorId);
                renderInfo.textContent = `Jugador (${camera.x.toFixed(2)}, ${camera.y.toFixed(2)}, ${camera.z.toFixed(2)}) · ángulo ${(camera.angle * 180 / Math.PI).toFixed(1)}° · inclinación ${(camera.pitch * 180 / Math.PI).toFixed(1)}° · ${canvasOutput.columns} × ${canvasOutput.rows} · sectores ${result.stats.sectorsVisited} · portales ${result.stats.portalsVisible}/${result.stats.portalTests} · segmentos ${result.stats.segmentsTested} · celdas portal ${result.stats.portalCellsPassed} · ocluidas ${result.stats.portalDepthCulled} · sector: ${result.cameraSectorId ?? "fuera del mapa"}`;
                lastInfoUpdate = timestamp;
            }
            requestAnimationFrame(renderLoop);
        }
        requestAnimationFrame(renderLoop);

        // 8. El visor BSP ya está sincronizado con el jugador desde el loop principal.

        // 9. Mostrar el resultado.
        output.textContent = JSON.stringify({
            ...summary,
            bsp: {
                initialSegs: initialSegs.length,
                stats: bspStats,
                audit,
                tree: bspSummary,
                renderer: {
                    mode: "interactive-player",
                    width: canvasOutput.columns,
                    height: canvasOutput.rows
                },
                subsectors: {
                    stats: subsectorGeometry.stats,
                    validation: subsectorGeometry.validation,
                    sectors: subsectorGeometry.sectors,
                    items: subsectorGeometry.subsectors.map(subsector => ({
                        id: subsector.id,
                        leafId: subsector.leafId,
                        sectorId: subsector.sectorId,
                        depth: subsector.depth,
                        area: subsector.area,
                        convex: subsector.convex,
                        loops: subsector.loops
                    }))
                }
            }
        }, null, 2);

        console.info(
            "Mapa cargado y BSP construido correctamente:",
            map
        );

    } catch (error) {
        output.textContent =
            `Error al inicializar el motor:\n${error.message}`;

        console.error(error);
    }
}

initialize();
