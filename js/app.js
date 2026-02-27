/**
 * Nordens Klippe 3D Viewer
 *
 * Loads a Gaussian Splat (.ply) of the historical photograph,
 * overlays a bounding box from VR measurements, and supports
 * desktop orbit + WebXR immersive viewing.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SplatMesh, SparkRenderer } from '@sparkjsdev/spark';

// ============================================================
// Configuration
// ============================================================
const SPLAT_URL = 'assets/nordens_klippe_color.ply';
const ANNOTATIONS_URL = 'js/annotations.json';

const BBOX_COLOR = 0xffdd00;
const BBOX_LABEL_COLOR = '#ffdd00';
const BG_COLOR = 0x0a0a14;

// ============================================================
// State
// ============================================================
let renderer, scene, camera, spark, controls;
let dolly;
let splatMesh = null;
let modelGroup = null;
let bboxGroup = null;
let annotations = null;
let bboxVisible = true;

// ============================================================
// Initialize
// ============================================================
async function init() {
    const container = document.getElementById('viewer-container');

    scene = new THREE.Scene();
    scene.background = new THREE.Color(BG_COLOR);

    camera = new THREE.PerspectiveCamera(
        60,
        container.clientWidth / container.clientHeight,
        0.01,
        500,
    );
    camera.position.set(0, 0.5, -1.5);

    dolly = new THREE.Group();
    dolly.add(camera);
    scene.add(dolly);

    renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.xr.enabled = true;
    container.appendChild(renderer.domElement);

    spark = new SparkRenderer({
        renderer: renderer,
        maxStdDev: Math.sqrt(5),
        preUpdate: false,
    });
    camera.add(spark);

    modelGroup = new THREE.Group();
    scene.add(modelGroup);

    bboxGroup = new THREE.Group();
    bboxGroup.name = 'bbox';
    modelGroup.add(bboxGroup);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0.3, -4.0);
    controls.update();

    setupUI(container);

    try {
        annotations = await loadAnnotations();
    } catch (_) {
        console.warn('No annotations loaded, bounding box will not display');
    }

    await loadSplat();

    if (annotations) {
        buildBoundingBox(annotations);
        updateDimensionsTable(annotations);
    }

    window.addEventListener('resize', () => onResize(container));

    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
        const dt = Math.min(clock.getDelta(), 0.1);
        if (!renderer.xr.isPresenting) {
            controls.update();
        } else {
            updateVRLocomotion(dt);
        }
        renderer.render(scene, camera);
    });

    document.getElementById('viewer-loading').style.display = 'none';
    document.getElementById('viewer-controls').style.display = 'flex';
}

// ============================================================
// Load Gaussian Splat
// ============================================================
async function loadSplat() {
    const mesh = new SplatMesh({ url: SPLAT_URL });
    await mesh.initialized;

    // OpenCV -> OpenGL coordinate flip
    mesh.quaternion.set(1, 0, 0, 0);

    splatMesh = mesh;
    modelGroup.add(mesh);

    console.log(`Loaded splat: ${mesh.numSplats.toLocaleString()} gaussians`);
}

// ============================================================
// Load Annotations
// ============================================================
async function loadAnnotations() {
    const resp = await fetch(ANNOTATIONS_URL);
    if (!resp.ok) throw new Error(`Annotations not found: ${resp.status}`);
    return resp.json();
}

// ============================================================
// Bounding Box Overlay
// ============================================================
function buildBoundingBox(ann) {
    while (bboxGroup.children.length > 0) {
        const c = bboxGroup.children[0];
        if (c.material) c.material.dispose();
        if (c.geometry) c.geometry.dispose();
        bboxGroup.remove(c);
    }

    if (!ann.points || ann.points.length < 4) return;

    const pts = ann.points.map(p =>
        new THREE.Vector3(p.position.x, p.position.y, p.position.z),
    );

    // Wireframe quad
    const linePoints = [...pts, pts[0]];
    const geom = new THREE.BufferGeometry().setFromPoints(linePoints);
    const mat = new THREE.LineBasicMaterial({
        color: BBOX_COLOR,
        linewidth: 2,
        depthTest: false,
    });
    const line = new THREE.LineLoop(geom, mat);
    line.renderOrder = 999;
    bboxGroup.add(line);

    // Edge labels
    for (let i = 0; i < 4; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % 4];
        const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
        const dist = a.distanceTo(b);
        const label = makeSprite(
            `${(dist * 100).toFixed(0)} cm`,
            { color: BBOX_LABEL_COLOR, fontSize: 44, height: 0.06 },
        );
        label.position.copy(mid);
        label.position.y += 0.03;
        label.renderOrder = 1000;
        bboxGroup.add(label);
    }

    // Center summary — determine correct height x width from geometry
    if (ann.dimensions) {
        const center = new THREE.Vector3();
        pts.forEach(p => center.add(p));
        center.divideScalar(4);

        const yRange01 = Math.abs(pts[1].y - pts[0].y);
        const yRange12 = Math.abs(pts[2].y - pts[1].y);
        let bannerH, bannerW;
        if (yRange01 > yRange12) {
            bannerH = ann.dimensions.width_cm;
            bannerW = ann.dimensions.height_cm;
        } else {
            bannerH = ann.dimensions.height_cm;
            bannerW = ann.dimensions.width_cm;
        }

        const summary = makeSprite(
            `${bannerW.toFixed(0)} × ${bannerH.toFixed(0)} cm`,
            { color: '#00ff88', bgColor: 'rgba(0, 40, 20, 0.85)', fontSize: 48, height: 0.1 },
        );
        summary.position.copy(center);
        summary.position.y += 0.12;
        summary.renderOrder = 1000;
        bboxGroup.add(summary);
    }
}

function makeSprite(text, opts = {}) {
    const {
        fontSize = 48,
        color = '#ffffff',
        bgColor = 'rgba(0, 0, 0, 0.7)',
        padding = 10,
        height = 0.08,
    } = opts;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = `bold ${fontSize}px monospace`;
    const metrics = ctx.measureText(text);
    canvas.width = Math.ceil(metrics.width + padding * 2);
    canvas.height = Math.ceil(fontSize * 1.4 + padding * 2);

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;
    ctx.font = `bold ${fontSize}px monospace`;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, padding, canvas.height / 2);

    const texture = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(spriteMat);
    const aspect = canvas.width / canvas.height;
    sprite.scale.set(height * aspect, height, 1);
    return sprite;
}

// ============================================================
// Update dimensions table from annotations
// ============================================================
function updateDimensionsTable(ann) {
    if (!ann.dimensions) return;

    // Determine which annotation axis is the banner's physical height vs width
    // by comparing the y-extent of the measured edges.
    const pts = ann.points.map(p => p.position);
    const yRange01 = Math.abs(pts[1].y - pts[0].y);
    const yRange12 = Math.abs(pts[2].y - pts[1].y);

    // The edge pair with larger y-extent is the vertical (height) of the banner
    let bannerHeight, bannerWidth;
    if (yRange01 > yRange12) {
        bannerHeight = ann.dimensions.width_cm;
        bannerWidth = ann.dimensions.height_cm;
    } else {
        bannerHeight = ann.dimensions.height_cm;
        bannerWidth = ann.dimensions.width_cm;
    }

    const wEl = document.getElementById('dim-width');
    const hEl = document.getElementById('dim-height');
    if (wEl) wEl.textContent = `~${bannerWidth.toFixed(0)} cm`;
    if (hEl) hEl.textContent = `~${bannerHeight.toFixed(0)} cm`;
}

// ============================================================
// VR Entry
// ============================================================
async function enterVR() {
    if (!navigator.xr) return;
    const supported = await navigator.xr.isSessionSupported('immersive-vr');
    if (!supported) return;

    const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
    });

    renderer.xr.setReferenceSpaceType('local-floor');
    await renderer.xr.setSession(session);

    controls.enabled = false;

    session.addEventListener('end', () => {
        controls.enabled = true;
    });
}

// ============================================================
// VR Locomotion (thumbstick)
// ============================================================
const _locomotionDir = new THREE.Vector3();
const _locomotionRight = new THREE.Vector3();

function updateVRLocomotion(dt) {
    const session = renderer.xr.getSession();
    if (!session) return;

    for (const source of session.inputSources) {
        if (!source.gamepad || source.handedness !== 'left') continue;
        const axes = source.gamepad.axes;
        let moveX = axes.length > 2 ? axes[2] : 0;
        let moveZ = axes.length > 3 ? axes[3] : 0;
        if (Math.abs(moveX) < 0.15) moveX = 0;
        if (Math.abs(moveZ) < 0.15) moveZ = 0;
        if (moveX === 0 && moveZ === 0) continue;

        camera.getWorldDirection(_locomotionDir);
        _locomotionDir.y = 0;
        _locomotionDir.normalize();
        _locomotionRight.crossVectors(_locomotionDir, new THREE.Vector3(0, 1, 0)).normalize();

        dolly.position.addScaledVector(_locomotionDir, -moveZ * 2.0 * dt);
        dolly.position.addScaledVector(_locomotionRight, moveX * 2.0 * dt);
    }
}

// ============================================================
// UI Setup
// ============================================================
function setupUI(container) {
    // Reset camera
    document.getElementById('btn-reset-camera').addEventListener('click', () => {
        camera.position.set(0, 0.5, -1.5);
        controls.target.set(0, 0.3, -4.0);
        controls.update();
    });

    // Toggle bounding box
    document.getElementById('btn-toggle-bbox').addEventListener('click', () => {
        bboxVisible = !bboxVisible;
        bboxGroup.visible = bboxVisible;
    });

    // VR button
    const vrBtn = document.getElementById('btn-enter-vr');
    if (navigator.xr) {
        navigator.xr.isSessionSupported('immersive-vr').then(supported => {
            if (supported) {
                vrBtn.style.display = '';
                vrBtn.addEventListener('click', () => enterVR());
            }
        }).catch(() => {});
    }
}

function onResize(container) {
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
}

// ============================================================
// Boot
// ============================================================
init().catch(err => {
    console.error('Viewer init failed:', err);
    const loading = document.getElementById('viewer-loading');
    if (loading) {
        loading.querySelector('span').textContent = `Feil ved lasting: ${err.message}`;
        loading.querySelector('.spinner').style.display = 'none';
    }
});
