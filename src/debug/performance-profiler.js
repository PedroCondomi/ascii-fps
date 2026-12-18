const SAMPLE_LIMIT = 180;
const UPDATE_INTERVAL = 250;

/** HUD de diagnóstico. Recibe mediciones externas para no acoplarse al renderer. */
export function createPerformanceProfiler(container) {
    if (!container) throw new Error("No se encontró el contenedor del profiler.");

    container.innerHTML = `
        <div class="profiler__summary">
            <article class="profiler__metric profiler__metric--primary"><span>FPS promedio</span><strong data-value="fps">—</strong><small data-value="fps-range">Esperando muestras</small></article>
            <article class="profiler__metric profiler__metric--primary"><span>Frame time promedio</span><strong><b data-value="frame">—</b><small> ms</small></strong><small data-value="p95">P95: — ms</small></article>
            <article class="profiler__metric"><span>Jugador</span><strong><b data-value="player">—</b><small> ms</small></strong></article>
            <article class="profiler__metric"><span>Renderer</span><strong><b data-value="renderer">—</b><small> ms</small></strong></article>
            <article class="profiler__metric"><span>Salida Canvas</span><strong><b data-value="canvas">—</b><small> ms</small></strong></article>
        </div>
        <div class="profiler__details">
            <div><span>Sectores visibles</span><strong data-value="sectors">—</strong></div>
            <div><span>Portales visibles / evaluados</span><strong data-value="portals">—</strong></div>
            <div><span>Nodos BSP visitados</span><strong data-value="nodes">—</strong></div>
            <div><span>Subsectors visitados</span><strong data-value="subsectors">—</strong></div>
            <div><span>Segmentos evaluados</span><strong data-value="segments">—</strong></div>
            <div><span>Columnas de pared</span><strong data-value="wall-columns">—</strong></div>
            <div><span>Celdas de pared</span><strong data-value="wall-cells">—</strong></div>
            <div><span>Celdas de planos</span><strong data-value="plane-cells">—</strong></div>
            <div><span>Sector del jugador</span><strong data-value="sector">—</strong></div>
        </div>
        <p class="profiler__note">Mediciones locales del navegador · ventana móvil de hasta 180 frames.</p>
    `;

    const values = new Map([...container.querySelectorAll("[data-value]")].map(node => [node.dataset.value, node]));
    const samples = [];
    let lastUpdate = 0;

    function set(key, value) {
        const node = values.get(key);
        if (node) node.textContent = value;
    }

    function average(key) {
        return samples.reduce((sum, sample) => sum + sample[key], 0) / Math.max(1, samples.length);
    }

    function percentile(key, fraction) {
        const sorted = samples.map(sample => sample[key]).sort((a, b) => a - b);
        return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))] ?? 0;
    }

    function update(timestamp, metrics) {
        if (metrics.frameTime > 0 && Number.isFinite(metrics.frameTime)) {
            samples.push({
                frameTime: metrics.frameTime,
                player: metrics.playerMs,
                renderer: metrics.rendererMs,
                canvas: metrics.canvasMs
            });
            if (samples.length > SAMPLE_LIMIT) samples.shift();
        }

        if (timestamp - lastUpdate < UPDATE_INTERVAL) return;
        lastUpdate = timestamp;
        if (!samples.length) return;

        const avgFrame = average("frameTime");
        const fps = 1000 / Math.max(avgFrame, 0.01);
        set("fps", fps.toFixed(1));
        set("fps-range", `${samples.length} frames · ${Math.min(...samples.map(s => 1000 / Math.max(s.frameTime, 0.01))).toFixed(0)}–${Math.max(...samples.map(s => 1000 / Math.max(s.frameTime, 0.01))).toFixed(0)} FPS`);
        set("frame", avgFrame.toFixed(2));
        set("p95", `P95: ${percentile("frameTime", 0.95).toFixed(2)} ms`);
        set("player", average("player").toFixed(3));
        set("renderer", average("renderer").toFixed(3));
        set("canvas", average("canvas").toFixed(3));

        const stats = metrics.stats ?? {};
        set("sectors", stats.sectorsVisited ?? 0);
        set("portals", `${stats.portalsVisible ?? 0} / ${stats.portalTests ?? 0}`);
        set("nodes", stats.nodesVisited ?? 0);
        set("subsectors", stats.subsectorsVisited ?? 0);
        set("segments", stats.segmentsTested ?? 0);
        set("wall-columns", stats.wallColumns ?? 0);
        set("wall-cells", stats.wallCellsWritten ?? 0);
        set("plane-cells", stats.planeCellsWritten ?? 0);
        set("sector", metrics.cameraSectorId ?? "fuera del mapa");
    }

    return { update };
}
