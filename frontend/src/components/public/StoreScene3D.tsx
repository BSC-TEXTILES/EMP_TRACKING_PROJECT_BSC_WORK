import { useEffect, useRef } from 'react';
import * as THREE from 'three';

export interface SceneCategory {
  slug: string;
  name: string;
}

interface Props {
  categories: SceneCategory[];
  storeName?: string;
  onSelect: (slug: string) => void;
  onError?: () => void;
}

function labelTexture(title: string, subtitle: string, accent: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 512, 512);
  // Woven fabric pattern, drawn from the brand palette rather than a fake product photo.
  ctx.globalAlpha = 0.16;
  ctx.strokeStyle = '#ffffff';
  for (let i = -512; i < 512; i += 26) {
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 512, 512); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(i + 512, 0); ctx.lineTo(i, 512); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(20,35,40,0.28)';
  ctx.fillRect(0, 330, 512, 182);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = '600 22px Georgia, serif';
  ctx.fillText(subtitle.toUpperCase(), 256, 372);
  const words = title.toUpperCase().split(' ');
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (test.length > 14 && line) { lines.push(line); line = word; } else line = test;
  }
  if (line) lines.push(line);
  ctx.font = '700 46px Georgia, serif';
  const startY = 435 - (lines.length - 1) * 26;
  lines.forEach((l, index) => ctx.fillText(l, 256, startY + index * 48));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function signTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, 1024, 256);
  gradient.addColorStop(0, '#263d4a');
  gradient.addColorStop(1, '#365b60');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1024, 256);
  ctx.strokeStyle = '#c9a66b';
  ctx.lineWidth = 4;
  ctx.strokeRect(16, 16, 992, 224);
  ctx.fillStyle = '#f8f5ef';
  ctx.textAlign = 'center';
  ctx.font = '700 86px Georgia, serif';
  ctx.fillText('BSC TEXTILES', 512, 118);
  ctx.font = '500 30px Georgia, serif';
  ctx.fillStyle = '#e8e2d6';
  ctx.fillText('COMPLETE FAMILY STORE  ·  SINCE 1938', 512, 176);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const ACCENTS = ['#722f37', '#365b60', '#8a6a3f', '#263d4a', '#5d6f5a', '#7b4b45', '#3f5c6b', '#8a784f', '#6b4d57', '#48615f'];

export default function StoreScene3D({ categories, storeName, onSelect, onError }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const errorRef = useRef(onError);
  errorRef.current = onError;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      mount.dataset.sceneError = '1';
      errorRef.current?.();
      return;
    }

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#f2ede3');
    scene.fog = new THREE.Fog('#f2ede3', 14, 30);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth < 768 ? 1.25 : 1.6));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.shadowMap.enabled = window.innerWidth >= 768;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.setAttribute('aria-label', 'Interactive 3D BSC store. Drag to rotate, scroll or pinch to zoom, select a collection.');
    mount.appendChild(renderer.domElement);

    const camera = new THREE.PerspectiveCamera(window.innerWidth < 640 ? 56 : 48, mount.clientWidth / Math.max(1, mount.clientHeight), 0.1, 80);
    const target = new THREE.Vector3(0, 1.6, -1.2);
    let yaw = 0;
    let pitch = 0.07;
    let distance = window.innerWidth < 640 ? 9.6 : 9.2;

    const updateCamera = () => {
      pitch = Math.max(-0.14, Math.min(0.55, pitch));
      distance = Math.max(5.5, Math.min(15, distance));
      camera.position.set(
        target.x + Math.sin(yaw) * Math.cos(pitch) * distance,
        target.y + 0.8 + Math.sin(pitch) * distance,
        target.z + Math.cos(yaw) * Math.cos(pitch) * distance,
      );
      camera.lookAt(target);
    };
    updateCamera();

    const hemi = new THREE.HemisphereLight('#fff8ec', '#6b5b4a', 1.25);
    scene.add(hemi);
    const key = new THREE.DirectionalLight('#fff2d8', 2.1);
    key.position.set(4, 9, 7);
    key.castShadow = renderer.shadowMap.enabled;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 30;
    key.shadow.camera.left = -8;
    key.shadow.camera.right = 8;
    key.shadow.camera.top = 8;
    key.shadow.camera.bottom = -8;
    scene.add(key);
    const warm = new THREE.PointLight('#e6b56b', 22, 14, 2);
    warm.position.set(-3.5, 3.4, 1.6);
    scene.add(warm);
    const cool = new THREE.PointLight('#9fc4c8', 16, 14, 2);
    cool.position.set(3.8, 3, -0.4);
    scene.add(cool);

    const materials: THREE.Material[] = [];
    const geometries: THREE.BufferGeometry[] = [];
    const textures: THREE.Texture[] = [];
    const track = <T extends THREE.Material | THREE.BufferGeometry | THREE.Texture>(item: T): T => {
      if (item instanceof THREE.Material) materials.push(item);
      else if (item instanceof THREE.BufferGeometry) geometries.push(item);
      else textures.push(item);
      return item;
    };

    // Room shell
    const floorMat = track(new THREE.MeshStandardMaterial({ color: '#d9c8ae', roughness: 0.58, metalness: 0.05 }));
    const floor = new THREE.Mesh(track(new THREE.BoxGeometry(18, 0.18, 15)), floorMat);
    floor.position.set(0, -0.09, -1.5);
    floor.receiveShadow = true;
    scene.add(floor);

    const wallMat = track(new THREE.MeshStandardMaterial({ color: '#f4efe5', roughness: 0.9 }));
    const backWall = new THREE.Mesh(track(new THREE.BoxGeometry(18, 7.5, 0.24)), wallMat);
    backWall.position.set(0, 3.65, -7.2);
    backWall.receiveShadow = true;
    scene.add(backWall);
    const sideMat = track(new THREE.MeshStandardMaterial({ color: '#e8e2d6', roughness: 0.9 }));
    const leftWall = new THREE.Mesh(track(new THREE.BoxGeometry(0.24, 7.5, 15)), sideMat);
    leftWall.position.set(-8.9, 3.65, -0.5);
    scene.add(leftWall);
    const rightWall = leftWall.clone();
    rightWall.position.x = 8.9;
    scene.add(rightWall);
    const ceiling = new THREE.Mesh(track(new THREE.BoxGeometry(18, 0.2, 15)), track(new THREE.MeshStandardMaterial({ color: '#fbf8f1', roughness: 1 })));
    ceiling.position.set(0, 7.4, -0.5);
    scene.add(ceiling);

    // Entrance doors on the back wall (animated opening)
    const doorMat = track(new THREE.MeshStandardMaterial({ color: '#365b60', roughness: 0.35, metalness: 0.25 }));
    const frameMat = track(new THREE.MeshStandardMaterial({ color: '#b69662', roughness: 0.35, metalness: 0.55 }));
    const frame = new THREE.Mesh(track(new THREE.BoxGeometry(4.7, 5.2, 0.32)), frameMat);
    frame.position.set(0, 2.6, -6.95);
    scene.add(frame);
    const doorL = new THREE.Mesh(track(new THREE.BoxGeometry(2.05, 4.75, 0.18)), doorMat);
    const doorR = doorL.clone();
    const pivotL = new THREE.Group();
    const pivotR = new THREE.Group();
    pivotL.position.set(-2.1, 2.5, -6.74);
    pivotR.position.set(2.1, 2.5, -6.74);
    doorL.position.x = 1.025;
    doorR.position.x = -1.025;
    pivotL.add(doorL);
    pivotR.add(doorR);
    scene.add(pivotL, pivotR);
    const glassMat = track(new THREE.MeshStandardMaterial({ color: '#dce8e8', roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.5 }));
    for (const pivot of [pivotL, pivotR]) {
      const glass = new THREE.Mesh(track(new THREE.BoxGeometry(1.45, 3.3, 0.22)), glassMat);
      glass.position.set(pivot === pivotL ? 1.025 : -1.025, 0.25, 0.02);
      pivot.add(glass);
    }

    // Brand sign above the doors
    const signMap = track(signTexture());
    const sign = new THREE.Mesh(
      track(new THREE.PlaneGeometry(7.4, 1.85)),
      track(new THREE.MeshBasicMaterial({ map: signMap })),
    );
    sign.position.set(0, 5.75, -6.6);
    scene.add(sign);

    // Interior boutique fixtures
    const shelfMat = track(new THREE.MeshStandardMaterial({ color: '#6f5943', roughness: 0.7 }));
    for (const side of [-1, 1]) {
      for (let row = 0; row < 3; row += 1) {
        const shelf = new THREE.Mesh(track(new THREE.BoxGeometry(4.6, 0.12, 0.85)), shelfMat);
        shelf.position.set(side * 6.15, 1.15 + row * 1.25, -4.4);
        shelf.castShadow = true;
        scene.add(shelf);
        for (let i = 0; i < 5; i += 1) {
          const cloth = new THREE.Mesh(
            track(new THREE.BoxGeometry(0.68, 0.72, 0.55)),
            track(new THREE.MeshStandardMaterial({ color: ACCENTS[(i + row + (side > 0 ? 3 : 0)) % ACCENTS.length], roughness: 0.85 })),
          );
          cloth.position.set(side * 6.15 - 1.75 + i * 0.88, 1.6 + row * 1.25, -4.2);
          cloth.castShadow = true;
          scene.add(cloth);
        }
      }
    }

    // Category display plinths in an arc. These are the clickable objects.
    const clickable: THREE.Object3D[] = [];
    const items = categories.slice(0, 10);
    items.forEach((category, index) => {
      const angle = ((index / Math.max(1, items.length - 1)) - 0.5) * 1.75;
      const radius = 4.0 + (index % 2 === 0 ? 0.08 : -0.06);
      const x = Math.sin(angle) * radius;
      const z = -1.5 - Math.cos(angle) * radius + 1.3;
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      group.rotation.y = -angle * 0.28;

      const plinth = new THREE.Mesh(
        track(new THREE.CylinderGeometry(0.78, 0.9, 0.52, 32)),
        track(new THREE.MeshStandardMaterial({ color: '#e9dfcf', roughness: 0.5, metalness: 0.08 })),
      );
      plinth.position.y = 0.26;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      group.add(plinth);

      const accent = ACCENTS[index % ACCENTS.length];
      const map = track(labelTexture(category.name, 'BSC Collection', accent));
      const panel = new THREE.Mesh(
        track(new THREE.BoxGeometry(1.5, 1.5, 0.12)),
        track(new THREE.MeshStandardMaterial({ map, roughness: 0.65, metalness: 0.05, emissive: new THREE.Color(accent), emissiveIntensity: 0.05 })),
      );
      panel.position.y = 1.36;
      panel.castShadow = true;
      panel.userData.slug = category.slug;
      panel.userData.baseY = 1.36;
      panel.userData.phase = index * 0.65;
      group.add(panel);

      // Draped fabric silhouette behind the label, built from geometry (not a product photo).
      const drape = new THREE.Mesh(
        track(new THREE.ConeGeometry(0.74, 1.3, 24, 1, true, 0, Math.PI * 2)),
        track(new THREE.MeshStandardMaterial({ color: accent, roughness: 0.9, side: THREE.DoubleSide })),
      );
      drape.position.set(0, 1.55, -0.24);
      drape.scale.set(1.05, 1, 0.36);
      group.add(drape);

      scene.add(group);
      clickable.push(panel);
    });

    // Central woven fabric sculpture under the logo
    const sculptureMat = track(new THREE.MeshStandardMaterial({ color: '#722f37', roughness: 0.7, metalness: 0.15 }));
    const sculpture = new THREE.Mesh(track(new THREE.TorusKnotGeometry(0.72, 0.2, 120, 18, 2, 3)), sculptureMat);
    sculpture.position.set(3.7, 3.5, -4.4);
    sculpture.scale.setScalar(0.72);
    sculpture.castShadow = true;
    scene.add(sculpture);

    // Soft woven floor runner
    const runner = new THREE.Mesh(
      track(new THREE.BoxGeometry(2.6, 0.04, 9.2)),
      track(new THREE.MeshStandardMaterial({ color: '#722f37', roughness: 0.95 })),
    );
    runner.position.set(0, 0.02, -2.7);
    runner.receiveShadow = true;
    scene.add(runner);

    // Interaction: rotate, zoom, select
    let dragging = false;
    let moved = 0;
    let lastX = 0;
    let lastY = 0;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchStart = 0;

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const pick = (clientX: number, clientY: number): string | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickable, false);
      return hits.length ? String(hits[0].object.userData.slug ?? '') || null : null;
    };

    const onPointerDown = (event: PointerEvent) => {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      renderer.domElement.setPointerCapture(event.pointerId);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
      } else {
        dragging = true;
        moved = 0;
        lastX = event.clientX;
        lastY = event.clientY;
      }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchStart > 0) distance *= pinchStart / Math.max(1, dist);
        pinchStart = dist;
        updateCamera();
        return;
      }
      if (dragging) {
        const dx = event.clientX - lastX;
        const dy = event.clientY - lastY;
        moved += Math.abs(dx) + Math.abs(dy);
        lastX = event.clientX;
        lastY = event.clientY;
        yaw -= dx * 0.006;
        pitch += dy * 0.004;
        updateCamera();
        return;
      }
      if (event.pointerType === 'mouse') {
        renderer.domElement.style.cursor = pick(event.clientX, event.clientY) ? 'pointer' : 'grab';
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinchStart = 0;
      if (dragging && moved < 8) {
        const slug = pick(event.clientX, event.clientY);
        if (slug) selectRef.current(slug);
      }
      if (pointers.size === 0) dragging = false;
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      distance *= 1 + Math.sign(event.deltaY) * 0.08;
      updateCamera();
    };
    const onDoubleClick = () => { yaw = 0; pitch = 0.07; updateCamera(); };

    const el = renderer.domElement;
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('pointerleave', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('dblclick', onDoubleClick);

    const resize = () => {
      if (!mount.clientWidth || !mount.clientHeight) return;
      renderer.setSize(mount.clientWidth, mount.clientHeight);
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    let visible = true;
    const onVisibility = () => { visible = document.visibilityState === 'visible'; };
    document.addEventListener('visibilitychange', onVisibility);

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clock = new THREE.Clock();
    let rafId = 0;
    const render = () => {
      rafId = requestAnimationFrame(render);
      if (!visible) return;
      const t = clock.getElapsedTime();
      const open = Math.min(1, Math.max(0, (t - 0.5) / 2.2));
      const eased = reduceMotion ? 1 : 1 - Math.pow(1 - open, 3);
      pivotL.rotation.y = -eased * 1.22;
      pivotR.rotation.y = eased * 1.22;
      if (!reduceMotion) {
        sculpture.rotation.y = t * 0.18;
        sculpture.rotation.x = Math.sin(t * 0.3) * 0.14;
        for (const panel of clickable) {
          panel.position.y = Number(panel.userData.baseY) + Math.sin(t * 0.8 + Number(panel.userData.phase)) * 0.045;
        }
      }
      renderer.render(scene, camera);
    };
    render();

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerUp);
      el.removeEventListener('pointerleave', onPointerUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('dblclick', onDoubleClick);
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose();
      });
      materials.forEach((m) => m.dispose());
      geometries.forEach((g) => g.dispose());
      textures.forEach((t) => t.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
    };
  }, [categories, storeName]);

  return (
    <div
      ref={mountRef}
      className="relative h-[52vh] min-h-[340px] w-full overflow-hidden rounded-2xl border border-[#d8cdbd] bg-[#f2ede3] shadow-inner sm:h-[60vh]"
    />
  );
}
