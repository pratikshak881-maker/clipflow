import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import "./CinematicIntro.css";

const INTRO_DURATION_MS = 26_000;

interface CinematicIntroProps {
  onFinish: () => void;
}

const SCENES = [
  { title: "A creator steps into the studio.", sub: "One focused workspace. Every production tool within reach." },
  { title: "Footage becomes a living timeline.", sub: "Video, dialogue, sound, graphics, and AI working as one." },
  { title: "AI understands the cut.", sub: "Find moments, generate visuals, and narrate without leaving the edit." },
  { title: "Precision meets motion.", sub: "Keyframes, effects, reframing, and collaborative decisions in real time." },
  { title: "Your style shapes the system.", sub: "The studio learns your visual language while keeping you in control." },
  { title: "From first frame to final film.", sub: "CLIPFLOW is the AI editing universe built around the creator." },
];
const SCENE_MS = INTRO_DURATION_MS / SCENES.length;

const ORBIT_WORDS = ["UPLOAD", "TRANSCRIBE", "TRIM", "LAYER", "CAPTION", "CLIP", "REFINE", "EXPORT"];

function makeContext(width: number, height: number): CanvasRenderingContext2D | null {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d");
}

function toTexture(ctx: CanvasRenderingContext2D): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(ctx.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Restrained footage frame: deep gradient, hairline border, timecode and playhead.
function frameTexture(tint: string, index: number): THREE.CanvasTexture | null {
  const ctx = makeContext(640, 360);
  if (!ctx) return null;
  const gradient = ctx.createLinearGradient(0, 0, 640, 360);
  gradient.addColorStop(0, "#0a1020");
  gradient.addColorStop(0.55, tint);
  gradient.addColorStop(1, "#05070d");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 640, 360);
  ctx.strokeStyle = "rgba(160,190,255,0.45)";
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, 637, 357);
  ctx.fillStyle = "rgba(255,255,255,0.6)";
  ctx.font = "18px 'Courier New', monospace";
  ctx.fillText(
    `00:${String(index % 6).padStart(2, "0")}:${String((index * 17) % 60).padStart(2, "0")}:${String((index * 7) % 24).padStart(2, "0")}`,
    22,
    334,
  );
  ctx.fillStyle = "rgba(255,255,255,0.14)";
  ctx.fillRect(22, 306, 596, 3);
  ctx.fillStyle = "rgba(217,180,108,0.95)";
  ctx.fillRect(22, 306, 90 + ((index * 53) % 420), 3);
  return toTexture(ctx);
}

function wordTexture(word: string): THREE.CanvasTexture | null {
  const ctx = makeContext(512, 64);
  if (!ctx) return null;
  ctx.font = "300 30px 'Segoe UI', Helvetica, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(235,242,255,0.95)";
  ctx.fillText(word.split("").join(String.fromCharCode(8202, 8202)), 256, 32);
  return toTexture(ctx);
}

function glowTexture(inner: string, outer: string): THREE.CanvasTexture | null {
  const ctx = makeContext(256, 256);
  if (!ctx) return null;
  const gradient = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  gradient.addColorStop(0, inner);
  gradient.addColorStop(0.3, outer);
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 256);
  return toTexture(ctx);
}

function editorScreenTexture(): THREE.CanvasTexture | null {
  const ctx = makeContext(1280, 720);
  if (!ctx) return null;
  const gradient = ctx.createLinearGradient(0, 0, 1280, 720);
  gradient.addColorStop(0, "#090d18");
  gradient.addColorStop(1, "#121a2d");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1280, 720);
  ctx.fillStyle = "#dce4f7";
  ctx.font = "600 28px 'Segoe UI', sans-serif";
  ctx.fillText("CLIPFLOW STUDIO", 48, 58);
  ctx.fillStyle = "rgba(124,132,255,0.16)";
  ctx.fillRect(48, 86, 790, 370);
  ctx.strokeStyle = "rgba(175,188,225,0.24)";
  ctx.strokeRect(48.5, 86.5, 790, 370);
  const preview = ctx.createLinearGradient(70, 110, 820, 430);
  preview.addColorStop(0, "#142340");
  preview.addColorStop(0.55, "#1d3561");
  preview.addColorStop(1, "#080c18");
  ctx.fillStyle = preview;
  ctx.fillRect(70, 110, 746, 320);
  ctx.fillStyle = "rgba(238,240,247,0.9)";
  ctx.font = "700 54px 'Segoe UI', sans-serif";
  ctx.fillText("STORY / 03", 132, 278);
  ctx.fillStyle = "#8f96ff";
  ctx.fillRect(872, 94, 320, 362);
  ctx.fillStyle = "#f0f2f8";
  ctx.font = "600 24px 'Segoe UI', sans-serif";
  ctx.fillText("AI DIRECTOR", 908, 142);
  ctx.font = "18px 'Segoe UI', sans-serif";
  ["Find strongest scene", "Build vertical cut", "Match creator style"].forEach((line, index) => {
    ctx.fillStyle = "rgba(11,16,29,0.58)";
    ctx.fillRect(904, 176 + index * 74, 254, 50);
    ctx.fillStyle = "rgba(242,244,250,0.82)";
    ctx.fillText(line, 922, 207 + index * 74);
  });
  const trackColors = ["#6f78e8", "#b68f54", "#3e91a4", "#815fc0"];
  [0, 1, 2, 3].forEach((track) => {
    const y = 500 + track * 48;
    ctx.fillStyle = "rgba(180,194,228,0.36)";
    ctx.fillRect(48, y, 72, 26);
    for (let clip = 0; clip < 5; clip += 1) {
      const width = 80 + ((clip + track) % 3) * 54;
      const x = 140 + clip * 206 + (track % 2) * 34;
      ctx.fillStyle = `${trackColors[track]}${clip === 2 ? "ee" : "aa"}`;
      ctx.fillRect(x, y, width, 26);
    }
  });
  ctx.fillStyle = "#e6c47c";
  ctx.fillRect(430, 482, 2, 180);
  return toTexture(ctx);
}

function formatTimecode(seconds: number): string {
  const whole = Math.floor(seconds);
  const frames = Math.floor((seconds - whole) * 24);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `00:${pad(Math.floor(whole / 60))}:${pad(whole % 60)}:${pad(frames)}`;
}

/**
 * Full-screen 3D intro: an "editing galaxy". A spiral galaxy of light
 * turns slowly while footage frames and feature words orbit its core along
 * thin orbit lines, with a restrained HUD and six story scenes before login.
 */
function CinematicIntro({ onFinish }: CinematicIntroProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const timecodeRef = useRef<HTMLSpanElement | null>(null);
  const [scene, setScene] = useState(0);
  // Keep the latest callback without restarting the animation/timer on re-render.
  const onFinishRef = useRef(onFinish);
  useEffect(() => {
    onFinishRef.current = onFinish;
  }, [onFinish]);

  useEffect(() => {
    const startedAt = performance.now();
    const sceneTimer = window.setInterval(
      () => setScene((current) => Math.min(current + 1, SCENES.length - 1)),
      SCENE_MS,
    );
    const clockTimer = window.setInterval(() => {
      if (timecodeRef.current) {
        timecodeRef.current.textContent = formatTimecode((performance.now() - startedAt) / 1000);
      }
    }, 80);
    return () => {
      window.clearInterval(sceneTimer);
      window.clearInterval(clockTimer);
    };
  }, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const finishTimer = window.setTimeout(() => onFinishRef.current(), INTRO_DURATION_MS);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      // No WebGL (jsdom/tests or unsupported GPU): overlay, skip and timer still work.
      return () => window.clearTimeout(finishTimer);
    }

    const disposables: { dispose: () => void }[] = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    renderer.setClearColor(0x03040a, 1);
    const scene3d = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      55,
      mount.clientWidth / mount.clientHeight,
      0.1,
      400,
    );
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    mount.appendChild(renderer.domElement);

    // Background stars.
    const starCount = 1500;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i += 1) {
      const radius = 80 + Math.random() * 120;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      starPositions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
      starPositions[i * 3 + 2] = radius * Math.cos(phi);
    }
    const starGeometry = track(new THREE.BufferGeometry());
    starGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const starMaterial = track(
      new THREE.PointsMaterial({ size: 0.45, color: 0xcfd8ea, transparent: true, opacity: 0.7, depthWrite: false }),
    );
    scene3d.add(new THREE.Points(starGeometry, starMaterial));

    // Spiral galaxy: three arms, warm gold core fading to deep blue/violet.
    const galaxy = new THREE.Group();
    galaxy.rotation.x = -1.05;
    scene3d.add(galaxy);
    const galaxyCount = 9000;
    const galaxyPositions = new Float32Array(galaxyCount * 3);
    const galaxyColors = new Float32Array(galaxyCount * 3);
    const coreColor = new THREE.Color(0xffe6b0);
    const midColor = new THREE.Color(0x5b7cff);
    const edgeColor = new THREE.Color(0x4a2a8a);
    const mixed = new THREE.Color();
    const arms = 3;
    const galaxyRadius = 22;
    for (let i = 0; i < galaxyCount; i += 1) {
      const radius = Math.pow(Math.random(), 1.6) * galaxyRadius;
      const arm = (i % arms) / arms;
      const spin = radius * 0.32;
      const angle = arm * Math.PI * 2 + spin;
      const spread = (0.25 + radius * 0.05) * (Math.random() - 0.5) * 2;
      galaxyPositions[i * 3] = Math.cos(angle) * radius + Math.cos(angle + 1.57) * spread * 2;
      galaxyPositions[i * 3 + 1] = (Math.random() - 0.5) * (0.6 + (galaxyRadius - radius) * 0.05);
      galaxyPositions[i * 3 + 2] = Math.sin(angle) * radius + Math.sin(angle + 1.57) * spread * 2;
      const ratio = radius / galaxyRadius;
      if (ratio < 0.35) mixed.copy(coreColor).lerp(midColor, ratio / 0.35);
      else mixed.copy(midColor).lerp(edgeColor, (ratio - 0.35) / 0.65);
      const dim = 0.45 + Math.random() * 0.55;
      galaxyColors[i * 3] = mixed.r * dim;
      galaxyColors[i * 3 + 1] = mixed.g * dim;
      galaxyColors[i * 3 + 2] = mixed.b * dim;
    }
    const galaxyGeometry = track(new THREE.BufferGeometry());
    galaxyGeometry.setAttribute("position", new THREE.BufferAttribute(galaxyPositions, 3));
    galaxyGeometry.setAttribute("color", new THREE.BufferAttribute(galaxyColors, 3));
    const galaxyMaterial = track(
      new THREE.PointsMaterial({
        size: 0.16,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    const galaxyPoints = new THREE.Points(galaxyGeometry, galaxyMaterial);
    galaxy.add(galaxyPoints);

    const studio = new THREE.Group();
    studio.position.set(0, -2.4, 1);
    scene3d.add(studio);
    const deskMaterial = track(
      new THREE.MeshStandardMaterial({
        color: 0x111622,
        metalness: 0.76,
        roughness: 0.34,
      })
    );
    const desk = new THREE.Mesh(track(new THREE.BoxGeometry(20, 0.35, 5.5)), deskMaterial);
    desk.position.set(0, -2.5, 0);
    studio.add(desk);
    const screenTexture = editorScreenTexture();
    if (screenTexture) track(screenTexture);
    const screenMaterial = track(new THREE.MeshBasicMaterial({
      map: screenTexture ?? undefined,
      color: screenTexture ? 0xffffff : 0x111827,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.94,
    }));
    const screen = new THREE.Mesh(
      track(new THREE.PlaneGeometry(13.8, 7.76)),
      screenMaterial
    );
    screen.position.set(0, 3, -1.7);
    screen.rotation.x = -0.08;
    studio.add(screen);
    const screenGlow = new THREE.PointLight(0x7684ff, 70, 34, 1.7);
    screenGlow.position.set(0, 3, 1.5);
    studio.add(screenGlow);

    const creator = new THREE.Group();
    creator.position.set(0, -0.9, 4);
    studio.add(creator);
    const creatorMaterial = track(new THREE.MeshStandardMaterial({
      color: 0x06080d,
      metalness: 0.08,
      roughness: 0.82,
    }));
    const body = new THREE.Mesh(
      track(new THREE.CapsuleGeometry(1.15, 3.2, 8, 16)),
      creatorMaterial
    );
    body.position.y = 0;
    body.rotation.x = -0.17;
    creator.add(body);
    const head = new THREE.Mesh(track(new THREE.SphereGeometry(0.92, 24, 18)), creatorMaterial);
    head.position.set(0, 3, -0.4);
    creator.add(head);
    for (const x of [-1.35, 1.35]) {
      const arm = new THREE.Mesh(
        track(new THREE.CapsuleGeometry(0.28, 2.8, 6, 12)),
        creatorMaterial
      );
      arm.position.set(x, 1, 0.45);
      arm.rotation.z = x < 0 ? -0.38 : 0.38;
      arm.rotation.x = -0.72;
      creator.add(arm);
    }
    const rimLight = new THREE.PointLight(0xc4d0ff, 90, 24, 1.8);
    rimLight.position.set(-7, 8, 7);
    studio.add(rimLight);

    // Core glow.
    const coreGlow = glowTexture("rgba(255,240,215,0.95)", "rgba(217,180,108,0.35)");
    if (coreGlow) {
      track(coreGlow);
      const sprite = new THREE.Sprite(
        track(
          new THREE.SpriteMaterial({
            map: coreGlow,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            opacity: 0.9,
          }),
        ),
      );
      sprite.scale.set(14, 14, 1);
      scene3d.add(sprite);
    }

    // Orbit lines in the galaxy plane, with footage frames and words travelling on them.
    const orbitMaterial = track(
      new THREE.LineBasicMaterial({ color: 0x8aa4ff, transparent: true, opacity: 0.22 }),
    );
    const orbits = [
      { radius: 9, tilt: 0 },
      { radius: 13, tilt: 0 },
      { radius: 17.5, tilt: 0 },
    ];
    orbits.forEach(({ radius }) => {
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= 180; i += 1) {
        const a = (i / 180) * Math.PI * 2;
        points.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
      }
      const geometry = track(new THREE.BufferGeometry().setFromPoints(points));
      galaxy.add(new THREE.Line(geometry, orbitMaterial));
    });

    const tints = ["#101c36", "#1c1a14", "#0f2430", "#1c1630"];
    const frameGeometry = track(new THREE.PlaneGeometry(5.4, 3.04));
    const orbiters: { object: THREE.Object3D; radius: number; speed: number; phase: number }[] = [];
    const frameCount = 12;
    for (let i = 0; i < frameCount; i += 1) {
      const texture = frameTexture(tints[i % tints.length], i);
      if (texture) track(texture);
      const mesh = new THREE.Mesh(
        frameGeometry,
        track(
          new THREE.MeshBasicMaterial({
            map: texture ?? undefined,
            color: texture ? 0xffffff : 0x151b28,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 1,
          }),
        ),
      );
      galaxy.add(mesh);
      const orbit = orbits[i % orbits.length];
      orbiters.push({
        object: mesh,
        radius: orbit.radius,
        speed: 0.09 - (i % orbits.length) * 0.02,
        phase: (i / frameCount) * Math.PI * 2,
      });
    }
    ORBIT_WORDS.forEach((word, index) => {
      const texture = wordTexture(word);
      if (texture) track(texture);
      const sprite = new THREE.Sprite(
        track(new THREE.SpriteMaterial({ map: texture ?? undefined, transparent: true, depthWrite: false })),
      );
      sprite.scale.set(6.4, 0.8, 1);
      galaxy.add(sprite);
      orbiters.push({
        object: sprite,
        radius: 21,
        speed: -0.045,
        phase: (index / ORBIT_WORDS.length) * Math.PI * 2,
      });
    });

    const startedAt = performance.now();
    let frameId = 0;

    const animate = () => {
      const t = (performance.now() - startedAt) / 1000;
      const progress = Math.min(t / (INTRO_DURATION_MS / 1000), 1);

      // Slow cinematic push-in with a gentle orbit around the galaxy.
      const distance = 30 - progress * 8;
      const swing = Math.sin(t * 0.12) * 0.35;
      camera.position.set(Math.sin(swing) * distance, 6 + Math.cos(t * 0.1) * 1.5, Math.cos(swing) * distance);
      camera.lookAt(0, 0.2, 0);

      galaxy.rotation.y = t * 0.035;
      studio.position.y = -2.4 + Math.sin(t * 0.55) * 0.08;
      screenMaterial.opacity = 0.92 + Math.sin(t * 1.4) * 0.04;
      orbiters.forEach((orbiter) => {
        const angle = orbiter.phase + t * orbiter.speed;
        orbiter.object.position.set(Math.cos(angle) * orbiter.radius, 0, Math.sin(angle) * orbiter.radius);
        // Frames face the viewer (cancel the galaxy's tilt) so they stay legible.
        if (orbiter.object instanceof THREE.Mesh) {
          orbiter.object.quaternion.copy(galaxy.quaternion).invert().multiply(camera.quaternion);
        }
      });

      renderer.render(scene3d, camera);
      frameId = window.requestAnimationFrame(animate);
    };
    animate();

    const handleResize = () => {
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("resize", handleResize);

    return () => {
      window.clearTimeout(finishTimer);
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", handleResize);
      disposables.forEach((item) => item.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  const current = SCENES[scene];

  return (
    <div className="cinematic-intro" role="presentation">
      <div className="cinematic-intro__canvas" ref={mountRef} />
      <div className="cinematic-intro__overlay">
        <span className="cinematic-intro__corner cinematic-intro__corner--tl" />
        <span className="cinematic-intro__corner cinematic-intro__corner--tr" />
        <span className="cinematic-intro__corner cinematic-intro__corner--bl" />
        <span className="cinematic-intro__corner cinematic-intro__corner--br" />
        <div className="cinematic-intro__header">
          <div className="cinematic-intro__brand">CLIPFLOW</div>
          <div className="cinematic-intro__rule" />
          <p className="cinematic-intro__tagline">The creator’s AI editing universe</p>
        </div>
        <div className="cinematic-intro__hud" aria-hidden="true">
          <span className="cinematic-intro__rec">REC</span>
          <span ref={timecodeRef}>00:00:00:00</span>
          <span>
            {String(scene + 1).padStart(2, "0")} / {String(SCENES.length).padStart(2, "0")}
          </span>
        </div>
        <div className="cinematic-intro__footer">
          <div className="cinematic-intro__scene" key={scene} aria-live="polite">
            <h2>{current.title}</h2>
            <p>{current.sub}</p>
          </div>
          <div className="cinematic-intro__progress" aria-hidden="true">
            <div
              className="cinematic-intro__progress-fill"
              style={{ animationDuration: `${INTRO_DURATION_MS}ms` }}
            />
          </div>
          <button type="button" className="cinematic-intro__skip" onClick={onFinish}>
            Enter CLIPFLOW <span aria-hidden="true">↗</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export default CinematicIntro;
