const SVG_NS = "http://www.w3.org/2000/svg";
const COLORS = ["#4f8cff", "#e6a23c", "#20a779", "#bd83e6", "#e66b6b", "#35a9b8"];

/** Renderizador SVG auxiliar. No modifica el mapa ni las estructuras BSP. */
export function createBSPDebugView(container, { map, bspTree, subsectorGeometry }) {
    if (!container) throw new Error("No se encontró el contenedor del minimapa BSP.");

    const state = {
        selectedLeaf: "all",
        showOriginal: true,
        showPartitions: true,
        showSubsectors: true,
        showMinisegs: true,
        showLeafSegs: true,
        showSectors: true,
        showPlayer: true,
        player: null
    };

    const wrapper = document.createElement("section");
    wrapper.className = "bsp-debug";
    wrapper.innerHTML = `
        <div class="bsp-debug__toolbar">
            <label>Región <select data-control="leaf"><option value="all">Todas las hojas</option></select></label>
            <label><input type="checkbox" data-control="original" checked> Líneas originales</label>
            <label><input type="checkbox" data-control="partitions" checked> Particiones</label>
            <label><input type="checkbox" data-control="subsectors" checked> Subsectors</label>
            <label><input type="checkbox" data-control="minisegs" checked> Minisegs</label>
            <label><input type="checkbox" data-control="leafSegs" checked> Segs por hoja</label>
            <label><input type="checkbox" data-control="sectors" checked> Sectores</label>
            <label><input type="checkbox" data-control="player" checked> Jugador</label>
        </div>
        <div class="bsp-debug__canvas"><svg role="img" aria-label="Minimapa de depuración de la construcción BSP"></svg></div>
        <div class="bsp-debug__legend">
            <span><i class="legend-original"></i> Geometría original</span>
            <span><i class="legend-partition"></i> Particiones BSP</span>
            <span><i class="legend-miniseg"></i> Minisegs</span>
            <span><i class="legend-leaf"></i> Segmentos de hojas</span>
            <span><i class="legend-player"></i> Jugador / orientación</span>
        </div>
        <p class="bsp-debug__info" aria-live="polite"></p>
    `;
    container.replaceChildren(wrapper);

    const svg = wrapper.querySelector("svg");
    const select = wrapper.querySelector('[data-control="leaf"]');
    const info = wrapper.querySelector(".bsp-debug__info");
    const leaves = collectLeaves(bspTree);

    for (const leaf of leaves) {
        const option = document.createElement("option");
        option.value = leaf.id;
        option.textContent = `${leaf.id} · profundidad ${leaf.depth} · ${leaf.segCount} segs`;
        select.append(option);
    }

    select.addEventListener("change", () => { state.selectedLeaf = select.value; render(); });
    for (const [key, control] of Object.entries({
        original: "original", partitions: "partitions", subsectors: "subsectors",
        minisegs: "minisegs", leafSegs: "leafSegs", sectors: "sectors", player: "player"
    })) {
        wrapper.querySelector(`[data-control="${control}"]`).addEventListener("change", event => {
            const stateKey = ({ original: "showOriginal", partitions: "showPartitions", subsectors: "showSubsectors", minisegs: "showMinisegs", leafSegs: "showLeafSegs", sectors: "showSectors", player: "showPlayer" })[key];
            state[stateKey] = event.target.checked;
            render();
        });
    }

    const bounds = getBounds(map.vertices);
    const padding = Math.max(bounds.width, bounds.height) * 0.08 || 1;
    const view = {
        minX: bounds.minX - padding,
        minY: bounds.minY - padding,
        width: bounds.width + padding * 2 || 2,
        height: bounds.height + padding * 2 || 2
    };

    function point(p) {
        return `${p.x},${-p.y}`;
    }

    function addLine(group, a, b, className, extra = {}) {
        const line = svgElement("line", {
            x1: a.x, y1: -a.y, x2: b.x, y2: -b.y,
            class: className, ...extra
        });
        group.append(line);
    }

    function addPath(group, points, className, extra = {}) {
        if (!points?.length) return;
        const d = points.map((p, i) => `${i ? "L" : "M"}${point(p)}`).join(" ") + " Z";
        group.append(svgElement("path", { d, class: className, ...extra }));
    }

    function render() {
        svg.replaceChildren();
        svg.setAttribute("viewBox", `${view.minX} ${-view.minY - view.height} ${view.width} ${view.height}`);
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

        const subsectors = subsectorGeometry.subsectors || [];

        if (state.showSectors) {
            const group = svgElement("g", { class: "layer-sectors" });
            const sectorOrder = new Map((map.sectors || []).map((sector, index) => [sector.id, index]));
            for (const subsector of subsectors) {
                if (state.selectedLeaf !== "all" && subsector.leafId !== state.selectedLeaf) continue;
                const colorIndex = Math.max(0, sectorOrder.get(subsector.sectorId) ?? 0);
                for (const loop of subsector.loops || []) {
                    addPath(group, loop.points, "sector-shape", {
                        fill: COLORS[colorIndex % COLORS.length],
                        "fill-opacity": loop.type === "hole" ? 0.015 : 0.10,
                        "fill-rule": "evenodd",
                        "data-sector": subsector.sectorId
                    });
                }
            }
            svg.append(group);
        }
        if (state.showSubsectors) {
            const group = svgElement("g", { class: "layer-subsectors" });
            subsectors.forEach((subsector, index) => {
                if (state.selectedLeaf !== "all" && subsector.leafId !== state.selectedLeaf) return;
                for (const loop of subsector.loops) {
                    addPath(group, loop.points, "subsector-shape", {
                        fill: COLORS[index % COLORS.length],
                        "fill-opacity": loop.type === "hole" ? 0.05 : 0.13,
                        "fill-rule": "evenodd"
                    });
                }
            });
            svg.append(group);
        }

        if (state.showOriginal) {
            const group = svgElement("g", { class: "layer-original" });
            for (const line of map.lines) {
                const a = map.vertices.find(v => v.id === line.start);
                const b = map.vertices.find(v => v.id === line.end);
                if (a && b) addLine(group, a, b, "original-line");
            }
            svg.append(group);
        }

        if (state.showPartitions) {
            const group = svgElement("g", { class: "layer-partitions" });
            for (const node of collectNodes(bspTree)) {
                const p = node.partition;
                const length = Math.hypot(p.dx, p.dy);
                if (!length) continue;
                const extent = Math.hypot(view.width, view.height) * 1.5;
                const ux = p.dx / length;
                const uy = p.dy / length;
                addLine(group,
                    { x: p.x - ux * extent, y: p.y - uy * extent },
                    { x: p.x + ux * extent, y: p.y + uy * extent },
                    "partition-line");
            }
            svg.append(group);
        }

        if (state.showLeafSegs || state.showMinisegs) {
            const group = svgElement("g", { class: "layer-leaf-segs" });
            for (const subsector of subsectors) {
                if (state.selectedLeaf !== "all" && subsector.leafId !== state.selectedLeaf) continue;
                for (const seg of subsector.boundarySegs) {
                    if (seg.isMiniseg && !state.showMinisegs) continue;
                    if (!seg.isMiniseg && !state.showLeafSegs) continue;
                    addLine(group, seg.start, seg.end,
                        seg.isMiniseg ? "miniseg-line" : "leaf-seg-line");
                }
            }
            svg.append(group);
        }

        if (state.showPlayer && state.player) {
            const { x, y, angle = 0, sectorId = null } = state.player;
            const playerGroup = svgElement("g", {
                class: "layer-player",
                transform: `translate(${x} ${-y}) rotate(${-angle * 180 / Math.PI})`
            });
            playerGroup.append(svgElement("circle", { cx: 0, cy: 0, r: 0.32, class: "player-marker" }));
            playerGroup.append(svgElement("path", { d: "M 0.18 0 L -0.22 -0.17 L -0.22 0.17 Z", class: "player-direction" }));
            svg.append(playerGroup);
            if (sectorId !== null && sectorId !== undefined) {
                info.dataset.playerSector = sectorId;
            }
        }

        const chosen = state.selectedLeaf === "all"
            ? null
            : leaves.find(leaf => leaf.id === state.selectedLeaf);
        info.textContent = chosen
            ? `${chosen.id}: profundidad ${chosen.depth}, ${chosen.segCount} segmentos originales/derivados. Camino: ${chosen.path.map(step => `${step.side} (${step.partitionSegId})`).join(" → ") || "raíz"}.`
            : `${(map.sectors || []).length} sectores · ${leaves.length} hojas · ${subsectors.length} subsectors · ${subsectorGeometry.stats.minisegCount} minisegs · validación ${subsectorGeometry.validation.passed ? "correcta" : "con errores"}.`;
    }

    render();
    function updatePlayer(camera, sectorId) {
        if (!camera) return;
        state.player = { x: camera.x, y: camera.y, angle: camera.angle, sectorId };
        // Actualiza solo el marcador: no reconstruye las capas estáticas del mapa.
        const marker = svg.querySelector(".layer-player");
        if (!state.showPlayer) return;
        const transform = `translate(${camera.x} ${-camera.y}) rotate(${-camera.angle * 180 / Math.PI})`;
        if (marker) marker.setAttribute("transform", transform);
        else {
            const group = svgElement("g", { class: "layer-player", transform });
            group.append(svgElement("circle", { cx: 0, cy: 0, r: 0.32, class: "player-marker" }));
            group.append(svgElement("path", { d: "M 0.18 0 L -0.22 -0.17 L -0.22 0.17 Z", class: "player-direction" }));
            svg.append(group);
        }
        info.dataset.playerSector = sectorId ?? "fuera del mapa";
        info.dataset.playerPosition = `${camera.x.toFixed(2)}, ${camera.y.toFixed(2)}`;
    }

    return { render, updatePlayer };
}

function collectLeaves(node, result = [], path = []) {
    if (node.type === "leaf") {
        result.push({
            id: `leaf:${result.length}`,
            depth: node.depth,
            segCount: node.segs.length,
            path: node.partitionPath || path
        });
        return result;
    }
    collectLeaves(node.front, result, node.front?.partitionPath || [...path, { partitionSegId: node.partitionSegId, side: "FRONT" }]);
    collectLeaves(node.back, result, node.back?.partitionPath || [...path, { partitionSegId: node.partitionSegId, side: "BACK" }]);
    return result;
}

function collectNodes(node, result = []) {
    if (node.type === "leaf") return result;
    result.push(node);
    collectNodes(node.front, result);
    collectNodes(node.back, result);
    return result;
}

function getBounds(vertices) {
    const xs = vertices.map(v => v.x);
    const ys = vertices.map(v => v.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    return { minX, minY, width: maxX - minX, height: maxY - minY };
}

function svgElement(name, attributes = {}) {
    const element = document.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
}
