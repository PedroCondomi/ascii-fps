const DEFAULTS = Object.freeze({
    moveSpeed: 4,
    runMultiplier: 1.8,
    rotationSpeed: 1.8,
    mouseSensitivityX: 0.0022,
    mouseSensitivityY: 0.06,
    verticalSpeed: 2.5,
    pitchLimit: 20,
    collisionRadius: 0.18,
    eyeHeight: 1.6,
    playerHeight: 1.8,
    maxStepHeight: 0.75,
    maxDropHeight: 1.25
});

const COLLISION_EPSILON = 1e-7;

/**
 * Controlador de jugador prototipo.
 * Los límites de sector de dos sidedefs pueden cruzarse si el linedef define
 * un portal no bloqueante con altura suficiente para el cuerpo del jugador.
 */
export function createPlayerController({ map, topology, initialCamera, options = {} }) {
    if (!map?.sectors || !topology?.sectors || !initialCamera) {
        throw new Error("Faltan mapa, topología o cámara inicial.");
    }

    const config = { ...DEFAULTS, ...options };
    const camera = {
        x: initialCamera.x,
        y: initialCamera.y,
        z: initialCamera.z ?? config.eyeHeight,
        angle: initialCamera.angle ?? 0,
        fov: initialCamera.fov ?? Math.PI / 3,
        pitch: initialCamera.pitch ?? 0
    };

    const keys = new Set();
    let locked = false;
    let mouseX = 0;
    let mouseY = 0;

    const canvas = document.querySelector("#ascii-screen");
    const sidedefById = new Map(map.sidedefs.map(side => [side.id, side]));
    const lineById = new Map(map.lines.map(line => [line.id, line]));
    const vertexById = new Map(map.vertices.map(vertex => [vertex.id, vertex]));
    const sectorById = new Map(map.sectors.map(sector => [sector.id, sector]));
    const portalInfoByLineId = new Map();
    const portalsBySectorPair = new Map();

    for (const line of map.lines) {
        if (!line.leftSide || !line.rightSide) continue;
        const leftSide = sidedefById.get(line.leftSide);
        const rightSide = sidedefById.get(line.rightSide);
        if (!leftSide || !rightSide || leftSide.sector === rightSide.sector) continue;
        const leftSector = sectorById.get(leftSide.sector);
        const rightSector = sectorById.get(rightSide.sector);
        if (!leftSector || !rightSector) continue;

        const portalInfo = {
            line,
            leftSector,
            rightSector,
            openLow: Math.max(leftSector.floorHeight, rightSector.floorHeight),
            openHigh: Math.min(leftSector.ceilingHeight, rightSector.ceilingHeight)
        };
        portalInfoByLineId.set(line.id, portalInfo);
        const key = getSectorPairKey(leftSector.id, rightSector.id);
        let portals = portalsBySectorPair.get(key);
        if (!portals) {
            portals = [];
            portalsBySectorPair.set(key, portals);
        }
        portals.push(portalInfo);
    }

    const sectors = map.sectors.map(sector => {
        const loops = topology.sectors[sector.id].loops;
        return { sector, loops, bounds: getSectorBounds(loops) };
    });
    const sectorDataById = new Map(sectors.map(item => [item.sector.id, item]));

    const down = event => {
        const key = event.key.toLowerCase();
        if (["w", "a", "s", "d", "q", "e", "r", "f", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"].includes(key)) {
            event.preventDefault();
            keys.add(key);
        }
    };
    const up = event => keys.delete(event.key.toLowerCase());
    const blur = () => keys.clear();
    const moveMouse = event => {
        if (locked) {
            mouseX += event.movementX || 0;
            mouseY += event.movementY || 0;
        }
    };
    const lockChange = () => { locked = document.pointerLockElement === canvas; };
    const click = () => {
        if (document.pointerLockElement !== canvas) canvas?.requestPointerLock?.();
    };

    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    document.addEventListener("mousemove", moveMouse);
    document.addEventListener("pointerlockchange", lockChange);
    canvas?.addEventListener("click", click);

    function findSector(x, y) {
        for (const item of sectors) {
            const bounds = item.bounds;
            if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) continue;
            if (isInsideSector(x, y, item.loops)) return item.sector;
        }
        return null;
    }

    function canOccupyInSector(x, y, sector, cameraZ) {
        const sectorData = sectorDataById.get(sector.id);
        if (!sectorData || !isInsideSector(x, y, sectorData.loops)) return false;

        const radiusSquared = config.collisionRadius * config.collisionRadius;
        for (const loop of sectorData.loops) {
            const points = loop.points;
            for (let i = 0; i < points.length; i++) {
                const a = points[i];
                const b = points[(i + 1) % points.length];
                const line = loop.lineIds?.[i] ? lineById.get(loop.lineIds[i]) : null;

                if (line && canApproachPortal(line, sector, cameraZ)) {
                    // La abertura no es una pared. Sus extremos siguen actuando
                    // como jambas para impedir que el jugador atraviese esquinas.
                    const start = vertexById.get(line.start);
                    const end = vertexById.get(line.end);
                    if (distanceSquared(x, y, start.x, start.y) < radiusSquared ||
                        distanceSquared(x, y, end.x, end.y) < radiusSquared) {
                        return false;
                    }
                    continue;
                }

                if (pointSegmentDistanceSquared(x, y, a, b) < radiusSquared) {
                    return false;
                }
            }
        }
        return true;
    }

    function canApproachPortal(line, fromSector, cameraZ) {
        const portalInfo = portalInfoByLineId.get(line.id);
        if (!portalInfo || line.blocking) return false;
        const otherSector = portalInfo.leftSector.id === fromSector.id ? portalInfo.rightSector :
            portalInfo.rightSector.id === fromSector.id ? portalInfo.leftSector : null;
        if (!otherSector) return false;
        return getPortalStep(portalInfo, fromSector, otherSector, cameraZ) !== null;
    }

    function getPortalStep(portalInfo, fromSector, toSector, currentCameraZ) {
        if (portalInfo.line.blocking) return null;
        const heightDelta = toSector.floorHeight - fromSector.floorHeight;
        if (heightDelta > config.maxStepHeight || heightDelta < -config.maxDropHeight) return null;

        const openLow = portalInfo.openLow;
        const openHigh = portalInfo.openHigh;
        if (openHigh - openLow < config.playerHeight) return null;

        // Se mantiene la altura de los ojos respecto del piso al pasar de sector.
        const nextCameraZ = currentCameraZ + heightDelta;
        const currentFeetZ = currentCameraZ - config.eyeHeight;
        const nextFeetZ = nextCameraZ - config.eyeHeight;
        const headOffset = config.playerHeight - config.eyeHeight;
        const currentHeadZ = currentCameraZ + headOffset;
        const nextHeadZ = nextCameraZ + headOffset;

        // Al subir, el cuerpo debe quedar sobre el piso destino. Al bajar,
        // atraviesa la abertura desde el nivel alto y desciende al otro lado.
        const feetBelowOpening = heightDelta >= 0
            ? nextFeetZ < openLow - COLLISION_EPSILON
            : currentFeetZ < openLow - COLLISION_EPSILON;
        if (feetBelowOpening || Math.max(currentHeadZ, nextHeadZ) > openHigh + COLLISION_EPSILON) {
            return null;
        }
        return nextCameraZ;
    }

    function findPortalCrossing(fromX, fromY, toX, toY, fromSector, toSector) {
        const moveStart = { x: fromX, y: fromY };
        const moveEnd = { x: toX, y: toY };
        const rx = moveEnd.x - moveStart.x;
        const ry = moveEnd.y - moveStart.y;
        const moveLength = Math.hypot(rx, ry);
        if (moveLength <= COLLISION_EPSILON) return null;

        const candidatePortals = portalsBySectorPair.get(
            getSectorPairKey(fromSector.id, toSector.id)
        ) ?? [];

        for (const portalInfo of candidatePortals) {
            const line = portalInfo.line;
            if (line.blocking) continue;

            const start = vertexById.get(line.start);
            const end = vertexById.get(line.end);
            const sx = end.x - start.x;
            const sy = end.y - start.y;
            const denominator = cross(rx, ry, sx, sy);
            if (Math.abs(denominator) <= COLLISION_EPSILON) continue;

            const qpx = start.x - moveStart.x;
            const qpy = start.y - moveStart.y;
            const t = cross(qpx, qpy, sx, sy) / denominator;
            const u = cross(qpx, qpy, rx, ry) / denominator;
            if (t < -COLLISION_EPSILON || t > 1 + COLLISION_EPSILON ||
                u < -COLLISION_EPSILON || u > 1 + COLLISION_EPSILON) continue;

            const lineLength = Math.hypot(sx, sy);
            const distanceToJamb = Math.min(u, 1 - u) * lineLength;
            if (distanceToJamb < config.collisionRadius) continue;

            const nextCameraZ = getPortalStep(portalInfo, fromSector, toSector, camera.z);
            if (nextCameraZ === null) continue;
            return { line, nextCameraZ };
        }
        return null;
    }

    function tryMoveTo(x, y) {
        const fromSector = findSector(camera.x, camera.y);
        const targetSector = findSector(x, y);
        if (!fromSector || !targetSector) return false;

        let nextCameraZ = camera.z;
        if (fromSector.id !== targetSector.id) {
            const crossing = findPortalCrossing(
                camera.x, camera.y, x, y, fromSector, targetSector
            );
            if (!crossing) return false;
            nextCameraZ = crossing.nextCameraZ;
        }

        if (!canOccupyInSector(x, y, targetSector, nextCameraZ)) return false;
        camera.x = x;
        camera.y = y;
        camera.z = nextCameraZ;
        return true;
    }

    function update(deltaSeconds) {
        if (deltaSeconds <= 0) return;

        camera.angle += mouseX * config.mouseSensitivityX;
        camera.pitch = clamp(
            camera.pitch - mouseY * config.mouseSensitivityY,
            -config.pitchLimit,
            config.pitchLimit
        );
        mouseX = 0;
        mouseY = 0;

        const turn = (keys.has("e") || keys.has("arrowright") ? 1 : 0) -
            (keys.has("q") || keys.has("arrowleft") ? 1 : 0);
        camera.angle += turn * config.rotationSpeed * deltaSeconds;

        const forward = (keys.has("w") || keys.has("arrowup") ? 1 : 0) -
            (keys.has("s") || keys.has("arrowdown") ? 1 : 0);
        const strafe = (keys.has("d") ? 1 : 0) - (keys.has("a") ? 1 : 0);
        const movementLength = Math.hypot(forward, strafe) || 1;
        const speed = config.moveSpeed * (keys.has("shift") ? config.runMultiplier : 1) * deltaSeconds / movementLength;
        const cos = Math.cos(camera.angle);
        const sin = Math.sin(camera.angle);
        const dx = (cos * forward - sin * strafe) * speed;
        const dy = (sin * forward + cos * strafe) * speed;

        const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (config.collisionRadius * 0.5)));
        const stepX = dx / steps;
        const stepY = dy / steps;
        for (let i = 0; i < steps; i++) {
            if (stepX !== 0) tryMoveTo(camera.x + stepX, camera.y);
            if (stepY !== 0) tryMoveTo(camera.x, camera.y + stepY);
        }

        camera.z += ((keys.has("r") ? 1 : 0) - (keys.has("f") ? 1 : 0)) * config.verticalSpeed * deltaSeconds;
        const sector = findSector(camera.x, camera.y);
        if (sector) {
            camera.z = clamp(camera.z, sector.floorHeight + 0.25, sector.ceilingHeight - 0.25);
        }
    }

    function dispose() {
        window.removeEventListener("keydown", down);
        window.removeEventListener("keyup", up);
        window.removeEventListener("blur", blur);
        document.removeEventListener("mousemove", moveMouse);
        document.removeEventListener("pointerlockchange", lockChange);
        canvas?.removeEventListener("click", click);
    }

    return { update, getCamera: () => camera, dispose };
}

function isInsideSector(x, y, loops) {
    let inside = false;
    for (const loop of loops) {
        const points = loop.points;
        let loopInside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
            const a = points[i];
            const b = points[j];
            if ((a.y > y) !== (b.y > y) &&
                x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
                loopInside = !loopInside;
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

function pointSegmentDistanceSquared(x, y, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared > 0
        ? clamp(((x - a.x) * dx + (y - a.y) * dy) / lengthSquared, 0, 1)
        : 0;
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    return distanceSquared(x, y, px, py);
}

function distanceSquared(ax, ay, bx, by) {
    return (ax - bx) ** 2 + (ay - by) ** 2;
}

function cross(ax, ay, bx, by) {
    return ax * by - ay * bx;
}

function getSectorPairKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}
