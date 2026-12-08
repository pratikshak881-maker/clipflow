import { useEffect, useRef } from "react";
import * as THREE from "three";

interface GalaxyBackdropProps {
  intensity?: "subtle" | "immersive";
}

export default function GalaxyBackdrop({
  intensity = "subtle",
}: GalaxyBackdropProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (
      !mount ||
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    ) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: false,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      52,
      mount.clientWidth / Math.max(1, mount.clientHeight),
      0.1,
      250
    );
    camera.position.set(0, 3, 34);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.setClearColor(0x000000, 0);
    mount.appendChild(renderer.domElement);

    const starCount = intensity === "immersive" ? 4200 : 2200;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const palette = [
      new THREE.Color(0xb8c7ff),
      new THREE.Color(0x7c84ff),
      new THREE.Color(0xe7e6df),
      new THREE.Color(0x315b9a),
    ];
    for (let index = 0; index < starCount; index += 1) {
      const radius = 12 + Math.pow(Math.random(), 0.65) * 90;
      const angle = Math.random() * Math.PI * 2 + radius * 0.045;
      positions[index * 3] = Math.cos(angle) * radius;
      positions[index * 3 + 1] = (Math.random() - 0.5) * 34;
      positions[index * 3 + 2] = Math.sin(angle) * radius - 20;
      const color = palette[index % palette.length]!;
      colors[index * 3] = color.r;
      colors[index * 3 + 1] = color.g;
      colors[index * 3 + 2] = color.b;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const material = new THREE.PointsMaterial({
      size: intensity === "immersive" ? 0.11 : 0.075,
      transparent: true,
      opacity: intensity === "immersive" ? 0.72 : 0.42,
      vertexColors: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const stars = new THREE.Points(geometry, material);
    stars.rotation.x = -0.22;
    scene.add(stars);

    const rings = new THREE.Group();
    scene.add(rings);
    for (let index = 0; index < 4; index += 1) {
      const points: THREE.Vector3[] = [];
      const radius = 9 + index * 5;
      for (let step = 0; step <= 160; step += 1) {
        const angle = (step / 160) * Math.PI * 2;
        points.push(
          new THREE.Vector3(
            Math.cos(angle) * radius,
            Math.sin(angle * 2) * 0.35,
            Math.sin(angle) * radius
          )
        );
      }
      const ringGeometry = new THREE.BufferGeometry().setFromPoints(points);
      const ringMaterial = new THREE.LineBasicMaterial({
        color: index % 2 ? 0x6c78d9 : 0xc9a96f,
        transparent: true,
        opacity: intensity === "immersive" ? 0.17 : 0.08,
      });
      rings.add(new THREE.Line(ringGeometry, ringMaterial));
    }
    rings.rotation.x = 0.72;

    const pointer = new THREE.Vector2();
    const onPointerMove = (event: PointerEvent) => {
      pointer.x = (event.clientX / window.innerWidth - 0.5) * 2;
      pointer.y = (event.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    let frameId = 0;
    const started = performance.now();
    const render = () => {
      const time = (performance.now() - started) / 1000;
      stars.rotation.y += 0.00035;
      rings.rotation.y = time * 0.018;
      camera.position.x += (pointer.x * 1.8 - camera.position.x) * 0.025;
      camera.position.y += (3 - pointer.y * 0.8 - camera.position.y) * 0.025;
      camera.lookAt(0, 0, -10);
      renderer.render(scene, camera);
      frameId = window.requestAnimationFrame(render);
    };
    render();

    const resize = () => {
      camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("resize", resize);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      geometry.dispose();
      material.dispose();
      rings.children.forEach((child) => {
        if (child instanceof THREE.Line) {
          child.geometry.dispose();
          const lineMaterial = child.material;
          if (!Array.isArray(lineMaterial)) lineMaterial.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [intensity]);

  return (
    <div
      className={`galaxy-backdrop galaxy-backdrop--${intensity}`}
      ref={mountRef}
      aria-hidden="true"
    />
  );
}
