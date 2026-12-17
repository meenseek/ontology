import GraphInstructions from "./GraphInstructions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph3D from "react-force-graph-3d";
import type { ForceGraphMethods } from "react-force-graph-3d";
import { AdditiveBlending, CanvasTexture, Color, Group, LineBasicMaterial, Mesh, MOUSE, PlaneGeometry, Raycaster, ShaderMaterial, Sprite, SpriteMaterial, TOUCH, Vector2, Vector3 } from "three";
import type { Camera, Object3D, PerspectiveCamera, WebGLRenderer } from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { active, constellationView, diagramLinks, expandedCoreCameraFrame, kindName, knowledge, linkColor, linkKey, linkName, overviewLinkKeys, stateName } from "./graph";
import { nucleusLabelIds, nucleusLevel, nucleusView } from "./nuclei";
import type { NucleusView } from "./nuclei";
import { fixPosition } from "./positions";
import type { Positions } from "./positions";
import type { GraphLink, GraphView, Model, PositionedNode } from "./graph";
import { LAYOUT_WORLD_SPACING, MAX_RESTING_STAR_LABELS, MAX_VISIBLE_LABELS, advanceStarClock, coreCameraDistance, focusedCameraDistance, labelLeader, nodePresentation, nodeScreenMetrics, nodeScreenSize, nodeVisualRadius, spriteScale, screenPickDistance, starColor, starMotion, starPhase, starPerspectiveSize, starShape, stellarDepth, summaryAppearance, summaryHaloScale, visibleLabels, type StarClock, type SummaryHaloMotion } from "./presentation";
import { summaryGlyphTexture } from "./summary-glyph";
import { planCoreView, screenPlane, overviewFrame, spatialCameraFrame, coreReadingInsets } from "./view-layout";
import { CameraMotion, zoomCameraPose } from "./camera-motion";
import type { CameraPose } from "./camera-motion";
import MiniMap from "./MiniMap";
import { uiColors } from "./ui-colors";
import { PointerGesture } from "./pointer-gesture";
import { REVEAL_DURATION, retargetReveal, revealOpacity, revealState } from "./reveal-transition";

type RenderLink = Omit<GraphLink, "source" | "target">;
type PositionedLink = RenderLink & { source: PositionedNode; target: PositionedNode };
type Props = { positions: Positions; snapshot: Model; nodes: PositionedNode[]; links: GraphLink[]; selected: string | null; filteredGroup?: string | null; hasDisplayFilters?: boolean; explorerOpen?: boolean; rotate: boolean; allConnections?: boolean; reduced: boolean; visible: boolean; fit: number; disabled: boolean; onSelect: (id: string) => void; onClearSelection: () => boolean; onFit?: () => void; onToggleRotation?: () => void; onFailure: () => void };
type LabelSize = { width: number; height: number };
type MeasuredLabelSize = { ceil: LabelSize; rounded: LabelSize };
type MeasuredLabel = { compact: MeasuredLabelSize; detail: MeasuredLabelSize };
const readingOpacity = (members: ReadonlySet<string> | undefined, id: string, hovered: string | null) => members && !members.has(id) && id !== hovered ? .12 : 1;
type SpatialReveal = { members: ReadonlySet<string>; level: number; camera: { x: number; y: number; z: number }; target: { x: number; y: number; z: number } };
const coreLabel = (node: PositionedNode | undefined, count: number, view?: GraphView) => node?.kind === "folder" ? `폴더 묶음 · ${count - 1}개` : view === "purpose" ? `${node?.subject_name ?? node?.label ?? "목적 묶음"} · ${count}개` : `관계 묶음${node ? ` · ${nodePresentation(node, true).title}` : ""} · ${count}개`;
function texture(kind: "marker" | "selection" | "change") {
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("별 모양을 그릴 수 없습니다.");
  // The 10px taxonomy body needs a 1.25px stroke, independent of state rings.
  context.strokeStyle = "white"; context.lineWidth = kind === "marker" ? 16 : kind === "selection" ? 1 : 3;
  if (kind === "change") context.setLineDash([12, 10]);
  context.beginPath(); context.arc(64, 64, 56, 0, Math.PI * 2); context.stroke();
  return new CanvasTexture(canvas);
}
const screenVertexShader = `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 center = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec2 size = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
        center.xy += position.xy * size * -center.z;
        gl_Position = projectionMatrix * center;
      }
    `;

// Feather decorative light in drawing-buffer pixels, never bodies, state rings,
// DOM titles or the separate hit planes. A zero viewport leaves standalone draws unchanged.
const lightEdgeShader = `
      uniform vec2 uLightViewport;
      uniform float uLightFeather;
      float lightEdgeFade() {
        if (uLightFeather <= 0.0) return 1.0;
        vec2 edge = min(gl_FragCoord.xy, uLightViewport - gl_FragCoord.xy);
        return smoothstep(0.0, uLightFeather, min(edge.x, edge.y));
      }
`;
export function updateLightViewport(material: ShaderMaterial, renderer: WebGLRenderer) {
  const viewport = material.uniforms.uLightViewport.value as Vector2;
  renderer.getDrawingBufferSize(viewport);
  material.uniforms.uLightFeather.value = Math.min(24 * renderer.getPixelRatio(), Math.min(viewport.x, viewport.y) / 4);
}

/** One program and quad serve every star; only its spherical sampling field rotates. */
// After shader/motion edits, run the actual GPU checks in web/star-check.html.
export function starMaterial() {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
    uniforms: {
      uColor: { value: new Color() }, uOpacity: { value: 1 }, uPhase: { value: 0 },
      uLightViewport: { value: new Vector2() }, uLightFeather: { value: 0 },
      uRotation: { value: 0 }, uTilt: { value: 0 }, uDetail: { value: 0 }, uShimmer: { value: 1 }, uPixels: { value: 26 }, uShape: { value: 0 },
      uNear: { value: 0 }, uDepth: { value: 1 }, uWobble: { value: new Vector2() },
    },
    vertexShader: screenVertexShader,
    fragmentShader: `
      varying vec2 vUv;
      ${lightEdgeShader}
      uniform vec3 uColor;
      uniform float uOpacity, uPhase, uRotation, uTilt, uDetail, uShimmer, uPixels, uNear, uShape, uDepth;
      uniform vec2 uWobble;
      float hash(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }
      float noise(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
                       mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                       mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      void main() {
        vec2 p = vUv * 2.0 - 1.0 - uWobble;
        float distance = length(p);
        float spokes = uShape < 1.5 ? 4.0 : uShape < 2.5 ? 5.0 : 6.0;
        float silhouette = uShape < 0.5 ? 1.0 : 1.0 + 0.03 * (1.0 - 0.60 * uDetail) * cos(spokes * atan(p.y, p.x) + uPhase);
        float depth = clamp(uDepth, 0.0, 1.0);
        float radius = mix(mix(0.26, 0.38, depth), 0.50, uDetail) * silhouette;
        float r = distance / radius;
        if (distance >= 1.0) discard;
        float edge = fwidth(r);
        float disc = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r);
        vec3 normal = vec3(p / radius, sqrt(max(0.0, 1.0 - r * r)));
        float grain = 0.0;
        if (uDetail > 0.0 && r < 1.0) {
          // Tilt the sampling axis in the view plane; the spherical outline stays still.
          float ct = cos(uTilt), st = sin(uTilt);
          vec3 q = vec3(ct * normal.x - st * normal.y, st * normal.x + ct * normal.y, normal.z);
          float c = cos(uRotation), s = sin(uRotation);
          q = vec3(c * q.x + s * q.z, q.y, -s * q.x + c * q.z);
          q += vec3(uPhase, 0.0, uPhase * 0.37);
          float broad = noise(q * 3.4) * 0.75 + noise(q * 7.8) * 0.25;
          grain = ((broad - 0.5) * 0.8 + (noise(q * 20.0) - 0.5) * 0.10) * uDetail;
        }
        // Broad emissive structures cross the hot center without a dark hemisphere.
        float pulse = clamp((uShimmer - 0.7) / 0.3, 0.0, 1.0);
        float coreShimmer = mix(0.86, 1.0, pulse);
        float heat = exp(-r * r * 4.5);
        vec3 surface = mix(uColor, vec3(1.0), mix(0.35 + 0.55 * heat, 0.16 + 0.60 * heat, uDetail))
          * (0.90 + 0.10 * normal.z + grain) * coreShimmer * (1.0 + 0.12 * uNear)
          * mix(0.55 + 0.45 * depth, 1.0, uDetail);
        float fade = 1.0 - smoothstep(0.72, 1.0, distance);
        float halo = mix(mix(0.12, 0.48, depth), 0.28, uDetail) * exp(-mix(5.5, 8.0, uDetail)
          * max(0.0, distance - mix(radius * 0.7, 0.40, uDetail)));
        // Keep the glint about one CSS pixel wide, including at overview size.
        vec2 pixel = p * uPixels * 0.5;
        float primary = (exp(-pow(abs(pixel.x) / 0.55, 1.4)) * exp(-p.y * p.y * 2.0)
          + exp(-pow(abs(pixel.y) / 0.55, 1.4)) * exp(-p.x * p.x * 2.0))
          * (0.08 + 0.82 * pulse + 0.65 * uNear) * mix(0.45, 1.25, depth);
        vec2 diagonal = vec2(pixel.x + pixel.y, pixel.x - pixel.y) * 0.70710678;
        float secondary = (exp(-pow(abs(diagonal.x) / 0.42, 1.4))
          + exp(-pow(abs(diagonal.y) / 0.42, 1.4))) * exp(-distance * distance * 3.5)
          * (0.02 + 0.22 * pulse);
        // A brighter crest stays inside the same footprint and settles at close range.
        halo *= 1.0 + 0.70 * pulse * (1.0 - uDetail) + 1.1 * uNear;
        // A resolved surface retains the same glint family as a distant star.
        // Unresolved stars share core and corona pixels. Protect the complete
        // antialiased body footprint, then feather only its external light.
        float outerLight = smoothstep(1.0 + edge, 1.0 + 2.0 * edge, r);
        halo = (halo + (primary + secondary) * mix(1.0, 0.55, uDetail)) * fade * uShimmer
          * mix(1.0, lightEdgeFade(), outerLight);
        float alpha = clamp(disc + halo * (1.0 - disc), 0.0, 1.0);
        // A hot white core, a colored inner corona, then a soft tinted falloff.
        // Everything stays inside the existing quad; depth never changes picking or layout.
        vec3 corona = mix(uColor, vec3(1.0), 0.20 * exp(-distance * distance * 5.0));
        vec3 color = mix(corona, surface, disc / max(alpha, 0.0001));
        gl_FragColor = vec4(color, alpha * uOpacity);
        #include <colorspace_fragment>
      }
    `,
  });
}
/** Light belongs to an actual star/summary; it carries no graph data or hit target. */
export function cosmicLightMaterial() {
  return new ShaderMaterial({
    transparent: true, blending: AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false,
    uniforms: { uColor: { value: new Color() }, uOpacity: { value: 1 }, uPhase: { value: 0 },
      uLightViewport: { value: new Vector2() }, uLightFeather: { value: 0 },
      uTime: { value: 0 }, uDepth: { value: 1 }, uCloud: { value: 0 } },
    vertexShader: screenVertexShader,
    fragmentShader: `
      varying vec2 vUv;
      ${lightEdgeShader}
      uniform vec3 uColor;
      uniform float uOpacity, uPhase, uTime, uDepth, uCloud;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
          mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
      }
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float distance = length(p);
        if (distance >= 1.0) discard;
        float edge = 1.0 - smoothstep(0.66, 1.0, distance);
        float depth = clamp(uDepth, 0.0, 1.0);
        float field = exp(-dot(p,p) * 7.5);
        if (uCloud > 0.0) {
          float c = cos(uPhase), s = sin(uPhase);
          vec2 q = mat2(c,-s,s,c) * p;
          // Slow advection, with an independent phase per real summary. No expanding rings.
          vec2 drift = vec2(uTime * 0.022, -uTime * 0.013);
          float n = noise(q * 3.8 + drift + uPhase) * 0.67
            + noise(q * 9.3 - drift * 0.7 + uPhase) * 0.33;
          vec2 warped = q + vec2((n - 0.5) * 0.52, sin(q.x * 3.0 + uPhase) * 0.16);
          float veil = exp(-dot(warped * vec2(0.78,1.55), warped * vec2(0.78,1.55)) * 2.2);
          vec2 shoulder = warped - vec2(0.32, -0.18);
          float plume = exp(-dot(shoulder * vec2(1.5,1.05), shoulder * vec2(1.5,1.05)) * 4.0);
          float lane = smoothstep(0.025,0.17,abs(q.y + sin(q.x * 4.5 + uPhase) * 0.16));
          field = mix(field, (veil * (0.18 + n * n * 2.2) + plume * n * 0.5) * (0.12 + 0.88 * lane), uCloud);
        }
        // Preserve the star's hue; lift its chroma instead of washing the sky grey.
        float grey = min(uColor.r, min(uColor.g, uColor.b));
        vec3 chroma = max(vec3(0.0), uColor - grey * 0.75);
        chroma /= max(0.001, max(chroma.r, max(chroma.g, chroma.b)));
        vec3 color = mix(vec3(0.16,0.25,0.48), chroma, 0.55 + depth * 0.3);
        // A little white light keeps warm clouds luminous without increasing their opacity.
        color = mix(color, vec3(1.0), 0.18 * uCloud);
        float strength = mix(0.025, 0.19, depth) * mix(1.0, 2.0, uCloud);
        gl_FragColor = vec4(color, field * edge * strength * uOpacity * lightEdgeFade());
        #include <colorspace_fragment>
      }
    `,
  });
}
type CloudFade = { from: number; to: number; at: number; value: number };
/** Retarget from the observed light, including a reversed or interrupted disclosure. */
function cloudOpacity(state: CloudFade, target: number, now: number, reduced: boolean) {
  if (reduced) { state.from = state.to = state.value = target; state.at = now; return target; }
  const t = Math.max(0, Math.min(1, (now - state.at) / REVEAL_DURATION));
  const value = state.from + (state.to - state.from) * t * t * (3 - 2 * t);
  if (state.to !== target) { state.from = value; state.to = target; state.at = now; }
  state.value = value;
  return value;
}
function screenCosmicLight(geometry: PlaneGeometry, material: ShaderMaterial, node: PositionedNode,
  color: Color, count: number, clock: StarClock, isReduced: () => boolean, fade: () => number, retiringCloud = false) {
  const mesh = new Mesh(geometry, material), viewport = new Vector2(), position = new Vector3();
  const phase = starPhase(`${node.id}|light`), opacity = active(node) ? 1 : .35;
  mesh.name = "stellar-light";
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    renderer.getSize(viewport);
    updateLightViewport(material, renderer);
    mesh.getWorldPosition(position).applyMatrix4(camera.matrixWorldInverse);
    const perspective = starPerspectiveSize(-position.z, viewport.y, camera.projectionMatrix.elements[5]);
    const depth = stellarDepth(perspective);
    // The diffuse light is separate from the unchanged body/label/picking footprint.
    const pixels = count > 0 ? Math.min(600, summaryAppearance(count).pixels * (3.5 + depth))
      : Math.min(320, Math.max(16, perspective * 4));
    mesh.scale.setScalar(spriteScale(pixels, viewport.y, camera.projectionMatrix.elements[5]));
    mesh.updateMatrixWorld();
    material.uniforms.uColor.value.copy(color);
    material.uniforms.uOpacity.value = opacity * fade();
    material.uniforms.uPhase.value = phase;
    material.uniforms.uTime.value = advanceStarClock(clock, performance.now(), isReduced());
    material.uniforms.uDepth.value = depth;
    material.uniforms.uCloud.value = count > 0 ? 1 : 0;
    material.uniformsNeedUpdate = true;
    // A completed cloud performs no further draws; a new disclosure builds its mesh afresh.
    if (retiringCloud && material.uniforms.uOpacity.value === 0) mesh.visible = false;
  };
  return mesh;
}
function screenStar(geometry: PlaneGeometry, material: ShaderMaterial, node: PositionedNode, clock: StarClock, isReduced: () => boolean, cursor: { current: { x: number; y: number } | null }, dragged: { current: string | null }, minimumPixels = 0, haloMotion?: () => number, contactMotion?: () => { x: number; y: number; glow: number } | null, fade?: () => number) {
  const mesh = new Mesh(geometry, material), viewport = new Vector2(), position = new Vector3(), projected = new Vector3();
  const color = new Color(starColor(node));
  const phase = starPhase(node.id), opacity = active(node) ? 1 : .35;
  mesh.renderOrder = 1;
  // Its screen-sized quad is not a world-space culling or picking boundary.
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    renderer.getSize(viewport);
    updateLightViewport(material, renderer);
    mesh.getWorldPosition(position).applyMatrix4(camera.matrixWorldInverse);
    const pixels = Math.max(minimumPixels, nodeScreenSize(node.kind, -position.z, viewport.y, camera.projectionMatrix.elements[5]));
    mesh.scale.setScalar(spriteScale(pixels, viewport.y, camera.projectionMatrix.elements[5]));
    mesh.updateMatrixWorld();
    const motion = starMotion(pixels, phase, advanceStarClock(clock, performance.now(), isReduced()));
    let near = 0;
    if (cursor.current && position.z < 0) {
      projected.copy(position).applyMatrix4(camera.projectionMatrix);
      const distance = Math.hypot((projected.x + 1) * viewport.x / 2 - cursor.current.x, (1 - projected.y) * viewport.y / 2 - cursor.current.y);
      const reach = Math.max(0, 1 - distance / 52);
      near = reach * reach * (3 - 2 * reach);
    }
    // A shared material must upload every node's values, even between consecutive star draws.
    material.uniforms.uColor.value.copy(color);
    material.uniforms.uOpacity.value = opacity * (fade?.() ?? 1);
    material.uniforms.uPhase.value = phase;
    material.uniforms.uRotation.value = motion.rotation;
    material.uniforms.uTilt.value = motion.tilt;
    material.uniforms.uDetail.value = motion.detail;
    material.uniforms.uShimmer.value = motion.shimmer;
    material.uniforms.uPixels.value = pixels;
    // Use the unclamped perspective diameter so stars at the size floor still have depth.
    material.uniforms.uDepth.value = stellarDepth(starPerspectiveSize(-position.z, viewport.y, camera.projectionMatrix.elements[5]));
    material.uniforms.uShape.value = starShape(node.id);
    near = Math.max(near, dragged.current === node.id ? .8 : 0);
    const contact = contactMotion?.();
    near = Math.max(0, near + ((haloMotion?.() ?? 1) - 1) * 3 + (contact?.glow ?? 0) * .65);
    material.uniforms.uNear.value = near;
    const wobble = isReduced() ? 0 : near * 0.13;
    // Recoil moves the light inside its quad; the collision footprint and pick target stay fixed.
    material.uniforms.uWobble.value.set(wobble * Math.sin(clock.seconds * 9 + phase) + (contact?.x ?? 0) * .06,
      wobble * Math.cos(clock.seconds * 7 + phase) + (contact?.y ?? 0) * .06);
    material.uniformsNeedUpdate = true;
  };
  return mesh;
}
function screenSprite(material: SpriteMaterial, node: PositionedNode, part: "body" | "selection" | "change" | "hit", selected: boolean, minimumPixels = 0, fixedPixels?: number, scaleMotion?: () => number, rotationMotion?: () => number, paint?: () => void, fade?: () => number, pickable?: () => boolean) {
  const sprite = new Sprite(material), viewport = new Vector2(), position = new Vector3(), cursor = new Vector3();
  const opacity = (material.userData.baseOpacity ??= material.opacity) as number;
  const resize = (camera: Camera) => {
    sprite.getWorldPosition(position).applyMatrix4(camera.matrixWorldInverse);
    const pixels = Math.max(minimumPixels, nodeScreenSize(node.kind, -position.z, viewport.y, camera.projectionMatrix.elements[5]));
    const renderedPixels = (fixedPixels ?? nodeScreenMetrics(pixels, selected, node.changed)[part]) * (scaleMotion?.() ?? 1);
    sprite.scale.setScalar(spriteScale(renderedPixels, viewport.y, camera.projectionMatrix.elements[5]));
    sprite.updateMatrixWorld();
  };
  sprite.onBeforeRender = (renderer, _scene, camera) => {
    renderer.getSize(viewport); resize(camera);
    material.opacity = opacity * (fade?.() ?? 1);
    paint?.();
    if (rotationMotion) material.rotation = rotationMotion();
  };
  // Draw luminous bodies over native relation lines while retaining their positions.
  sprite.renderOrder = part === "hit" ? 0 : 1;
  const raycast = sprite.raycast;
  sprite.raycast = part === "hit" ? (raycaster, intersections) => {
    // Picking can precede a render after the camera moves, including behind a node.
    if (!raycaster.camera || pickable && !pickable()) return;
    raycaster.camera.updateMatrixWorld();
    resize(raycaster.camera);
    if (sprite.scale.x <= 0) return;
    const first = intersections.length;
    raycast.call(sprite, raycaster, intersections);
    if (intersections.length === first) return;
    sprite.getWorldPosition(position).project(raycaster.camera);
    raycaster.ray.at(1, cursor).project(raycaster.camera);
    const score = screenPickDistance(position, cursor, viewport.x, viewport.y);
    if (!Number.isFinite(score)) { intersections.splice(first); return; }
    // Both forcegraph hover/click and DragControls sort these hits by distance.
    // Preserve native hit eligibility, point and object; rank overlapping nodes by
    // screen-center proximity instead of camera depth. Native drag uses the object
    // world position for its plane, so this sort key does not alter dragging.
    for (let i = first; i < intersections.length; i++) intersections[i].distance = score;
  } : () => {};
  return sprite;
}
const endpoint = (value: string | number | { id?: string | number } | undefined) => typeof value === "object" ? value.id : value;
const membershipKey = (id: string, level: number) => JSON.stringify([level, id]);
const INTERACTIVE_PIXEL_RATIO = 1.25;
const INTERACTION_QUIET_MS = 360;
export default function Graph({ positions, snapshot, nodes, links, selected, filteredGroup = null, hasDisplayFilters = false, explorerOpen = false, rotate, allConnections = false, reduced, visible, fit, disabled, onSelect, onClearSelection, onFit, onToggleRotation, onFailure }: Props) {
  const ui = useMemo(() => uiColors(), []);
  const container = useRef<HTMLDivElement>(null);
  const graph = useRef<ForceGraphMethods<PositionedNode, RenderLink> | undefined>(undefined);
  const noteRenderInteraction = useRef<(() => void) | null>(null);
  const cameraMotion = useRef(new CameraMotion());
  const coreReturn = useRef<CameraPose | null>(null);
  const restoringCoreReturn = useRef<CameraPose | null>(null);
  const pendingReturn = useRef<CameraPose | null>(null);
  const getCamera = useCallback(() => {
    const instance = graph.current;
    if (!instance) return null;
    const camera = instance.camera() as PerspectiveCamera, controls = instance.controls() as OrbitControls;
    return { camera, pose: { position: { x: camera.position.x, y: camera.position.y, z: camera.position.z }, target: { x: controls.target.x, y: controls.target.y, z: controls.target.z } } };
  }, []);
  const writeCamera = useCallback((pose: CameraPose) => {
    const instance = graph.current;
    if (!instance) return;
    const controls = instance.controls() as OrbitControls;
    instance.camera().position.set(pose.position.x, pose.position.y, pose.position.z);
    controls.target.set(pose.target.x, pose.target.y, pose.target.z);
    controls.update(); instance.camera().updateMatrixWorld();
  }, []);
  const moveCamera = useCallback((position: CameraPose["position"], target: CameraPose["target"], duration: number) => {
    const view = getCamera();
    if (view) {
      (graph.current!.controls() as OrbitControls).autoRotate = false;
      writeCamera(cameraMotion.current.move(view.pose, { position, target }, performance.now(), duration));
    }
  }, [getCamera, writeCamera]);
  const panMiniMap = useCallback((pose: CameraPose) => { cameraMotion.current.stop(); pendingReturn.current = null; restoringCoreReturn.current = null; writeCamera(pose); }, [writeCamera]);
  const zoomMiniMap = useCallback((factor: number) => {
    const view = getCamera();
    if (!view) return;
    noteRenderInteraction.current?.();
    const controls = graph.current!.controls() as OrbitControls;
    cameraMotion.current.stop(); pendingReturn.current = null; restoringCoreReturn.current = null;
    const pose = zoomCameraPose(view.pose, factor, Math.max(1, controls.minDistance), controls.maxDistance);
    moveCamera(pose.position, pose.target, reduced ? 0 : 160);
  }, [getCamera, moveCamera, reduced]);
  useEffect(() => {
    if (reduced) { const pose = cameraMotion.current.finish(); if (pose) writeCamera(pose); }
  }, [reduced, writeCamera]);
  const labelLayer = useRef<HTMLDivElement>(null);
  const groupMarkerLayer = useRef<HTMLDivElement>(null);
  const coreCloseButton = useRef<HTMLButtonElement>(null);
  const spatialCloseButton = useRef<HTMLButtonElement>(null);
  const hoveredId = useRef<string | null>(null);
  const dragged = useRef<string | null>(null);
  const draggedSummary = useRef<{ id: string; members: readonly string[]; level: number; epoch: number } | null>(null);
  const summaryHalo = useRef<SummaryHaloMotion | null>(null);
  const packedOverview = useRef({ epoch: -1, views: new Set<string>() });
  // The view whose overview was last packed into the viewport frame; reframing it keeps that spread on screen.
  const framedOverview = useRef("");
  const overviewFrameKey = useRef("");
  const overviewZoom = useRef({ scale: 0, changedAt: 0, checkedFootprints: "" });
  const frozenSpatial = useRef<NucleusView | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [expandedCore, setExpandedCore] = useState<string | null>(null);
  const [corePage, setCorePage] = useState(0);
  const [showAllCore, setShowAllCore] = useState(false);
  const [spatialReveal, setSpatialReveal] = useState<SpatialReveal | null>(null);
  const groupRequest = JSON.stringify([filteredGroup, fit]);
  const [appliedGroupRequest, setAppliedGroupRequest] = useState("");
  if (groupRequest !== appliedGroupRequest) {
    // Apply disclosure and full-fit resets with their render, so a deferred
    // camera callback cannot enqueue a reset that later erases a sidebar choice.
    const core = filteredGroup ? constellationView(nodes, links, null, null, undefined, snapshot.view).cores
      .sort((a, b) => b.count - a.count || a.hub.localeCompare(b.hub))[0] : null;
    setAppliedGroupRequest(groupRequest); setExpandedCore(core?.hub ?? null);
    setCorePage(0); setShowAllCore(false); setSpatialReveal(null);
    coreReturn.current = null; pendingReturn.current = null; restoringCoreReturn.current = null;
  }
  const [movedGroups, setMovedGroups] = useState<Map<string, { representative: string; members: readonly string[]; level: number; epoch: number }>>(new Map());
  const [lodLevel, setLodLevel] = useState(0);
  const [settledRevision, setSettledRevision] = useState(0);
  const lodLevelRef = useRef(0), movingRef = useRef(false), settleMovingRef = useRef(false);
  const spatialCloseTimer = useRef<number | null>(null);
  const allowDrag = useRef(true);
  const pointer = useRef<{ pointerId: number; pointerType: string } | null>(null);
  const navigationKeys = useRef(new Set<string>());
  const controlPointer = useRef<{ pointerId: number; pointerType: string } | null>(null);
  const activePointers = useRef(new Map<number, string>());
  const gesture = useRef(new PointerGesture());
  const cursor = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const selectedId = useRef(selected); selectedId.current = selected;
  const [compactChrome, setCompactChrome] = useState(false);
  const [minimapRevision, setMinimapRevision] = useState(0);
  const resizeMinimap = useCallback(() => setMinimapRevision(value => value + 1), []);
  const [labelFontRevision, setLabelFontRevision] = useState(0);
  const measuredLabels = useRef({ source: snapshot.nodes, context: "", values: new Map<string, MeasuredLabel>() });
  const [hover, setHover] = useState<{ title: string; detail: string } | null>(null);
  const hoverPointer = useRef(true);
  const rendererHover = useRef<{ id: string | null; content: typeof hover }>({ id: null, content: null });
  const showRendererHover = () => {
    if (!hoverPointer.current || !cursor.current || disabled) return;
    hoveredId.current = rendererHover.current.id;
    setHover(rendererHover.current.content);
  };
  useEffect(() => { hoveredId.current = null; setHover(null); }, [selected, disabled]);
  const snapshotLinks = useMemo(() => diagramLinks(snapshot), [snapshot]);
  // Renderer endpoint mutation stays out of the reconciled model.
  const purposeSelection = snapshot.view === "purpose" && nodes.some(node => node.id === selected && node.kind === "subject") ? selected : null;
  const [appliedPurposeSelection, setAppliedPurposeSelection] = useState(purposeSelection);
  if (purposeSelection !== appliedPurposeSelection) {
    setAppliedPurposeSelection(purposeSelection);
    if (purposeSelection) { setCorePage(0); setShowAllCore(false); }
  }
  const presentation = useMemo(() => constellationView(nodes, links, selected, expandedCore, showAllCore ? undefined : corePage, snapshot.view),
    [nodes, links, selected, expandedCore, showAllCore, corePage, snapshot.view]);
  const { nodes: semanticNodes, links: displayLinks, counts: collapsedCounts, cores, disclosure } = presentation;
  const spatialLevel = Math.max(lodLevel, spatialReveal?.level ?? 0);
  const spatialLocks = useMemo(() => new Map([...movedGroups.values()].filter(group => group.level === spatialLevel && group.epoch === positions.groupEpoch).map(group => [group.representative, group.members])), [movedGroups, spatialLevel, positions.groupEpoch]);
  const spatial = useMemo(() => frozenSpatial.current ?? nucleusView(semanticNodes, snapshotLinks,
    spatialLevel, selected, spatialReveal?.members, spatialLocks), [semanticNodes, snapshotLinks, spatialLevel, selected, settledRevision, spatialReveal, spatialLocks]);
  const { nodes: currentDisplayNodes, counts: spatialCounts, groups: spatialGroups } = spatial;
  const revealKey = currentDisplayNodes.map(node => node.id).sort().join("|");
  // Context/filter changes must never retain content no longer in the current source.
  const revealContext = `${snapshot.scope}:${snapshot.view}:${nodes.map(node => node.id).sort().join("|")}`;
  const [reveal, setReveal] = useState(() => revealState(revealKey, revealContext, currentDisplayNodes.map(node => node.id)));
  if (reveal.key !== revealKey || reveal.context !== revealContext || reduced && (reveal.retiring.size > 0 || reveal.entering.size > 0)) {
    setReveal(retargetReveal(reveal, revealKey, revealContext, currentDisplayNodes.map(node => node.id), new Set(nodes.map(node => node.id)), performance.now(), reduced));
  }
  const revealRef = useRef(reveal); revealRef.current = reveal;
  useEffect(() => {
    const starts = [...reveal.entering.values(), ...reveal.retiring.values()];
    if (!starts.length) return;
    const timer = window.setTimeout(() => setReveal(current => retargetReveal(current, current.key, current.context,
      [...current.current], new Set(nodes.map(node => node.id)), performance.now(), reduced)), Math.max(0, Math.max(...starts) + REVEAL_DURATION - performance.now()) + 16);
    return () => window.clearTimeout(timer);
  }, [reveal, nodes, reduced]);
  const displayNodes = useMemo(() => [...currentDisplayNodes, ...nodes.filter(node => reveal.retiring.has(node.id))], [currentDisplayNodes, nodes, reveal]);
  const visualLinks = useMemo(() => {
    const ids = new Set(displayNodes.map(node => node.id));
    return [...displayLinks, ...links.filter(link => ids.has(link.source) && ids.has(link.target) &&
      (reveal.retiring.has(link.source) || reveal.retiring.has(link.target)) && !displayLinks.some(current => current.source === link.source && current.target === link.target && current.kind === link.kind))];
  }, [displayNodes, displayLinks, links, reveal]);
  const outlineLinks = useMemo(() => overviewLinkKeys(displayNodes, visualLinks), [displayNodes, visualLinks]);
  // Camera detail bands change visibility, not the content/status of the snapshot.
  const changedFootprints = useMemo(() => JSON.stringify(nodes.filter(node => node.changed).map(node => node.id).sort()), [nodes]);
  const groupTitle = useCallback((node: PositionedNode) => collapsedCounts.has(node.id)
    ? coreLabel(node, collapsedCounts.get(node.id)!, snapshot.view)
    : spatialCounts.has(node.id) ? `근접 묶음 · ${spatialCounts.get(node.id)}개` : nodePresentation(node, true).title,
  [collapsedCounts, spatialCounts, snapshot.view]);
  const navigationGroups = useMemo(() => currentDisplayNodes.filter(node => collapsedCounts.has(node.id) || spatialCounts.has(node.id) || ["subject", "folder"].includes(node.kind))
    .sort((a, b) => (collapsedCounts.get(b.id) ?? 0) - (collapsedCounts.get(a.id) ?? 0) || groupTitle(a).localeCompare(groupTitle(b)) || a.id.localeCompare(b.id)),
  [currentDisplayNodes, collapsedCounts, spatialCounts, groupTitle]);
  const summaryCounts = useMemo(() => {
    const counts = new Map(spatialCounts), byId = new Map(nodes.map(node => [node.id, node]));
    for (const [id, count] of collapsedCounts) counts.set(id, count - Number(byId.get(id)?.kind === "folder"));
    return counts;
  }, [nodes, collapsedCounts, spatialCounts]);
  const glyphMembers = useMemo(() => {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const members = new Map<string, PositionedNode[]>();
    for (const id of collapsedCounts.keys()) {
      const core = cores.find(candidate => candidate.hub === id);
      if (core) members.set(id, [...core.members].map(memberId => byId.get(memberId)).filter((node): node is PositionedNode => Boolean(node) && !(node!.id === id && (node!.kind === "folder" || snapshot.view === "purpose" && node!.kind === "subject"))));
    }
    for (const [id, group] of spatialGroups) members.set(id, group.members.map(memberId => byId.get(memberId)).filter((node): node is PositionedNode => Boolean(node)));
    return members;
  }, [nodes, collapsedCounts, cores, spatialGroups, snapshot.view]);
  const collapsibleCore = useMemo(() => !selected && expandedCore && constellationView(nodes, links, null, null, undefined, snapshot.view).counts.has(expandedCore), [nodes, links, selected, expandedCore, snapshot.view]);
  const selectedPurposeCore = cores.find(core => core.hub === purposeSelection);
  const activeExpandedCore = selectedPurposeCore?.hub ?? (collapsibleCore ? expandedCore : null);
  const purposeCore = snapshot.view === "purpose" && nodes.some(node => node.id === activeExpandedCore && node.kind !== "folder");
  const readingMembers = useMemo(() => purposeCore && !spatialReveal?.members.size
    ? cores.find(core => core.hub === activeExpandedCore)?.members : undefined, [purposeCore, activeExpandedCore, cores, spatialReveal]);
  const readingMembersRef = useRef(readingMembers); readingMembersRef.current = readingMembers;
  const pinnedNames = useMemo(() => new Set(size.width <= 700 && !activeExpandedCore && !spatialReveal?.members.size && !selected ? navigationGroups.filter(node => collapsedCounts.has(node.id)).slice(0, 6).map(node => node.id) : []),
    [navigationGroups, collapsedCounts, size.width, activeExpandedCore, spatialReveal, selected]);
  // A filter can remove a hub and expose members hidden in the full overview.
  // Give those visible nodes their own positions instead of stacking them at the missing hub.
  const exposesHiddenMembers = useMemo(() => {
    if (nodes.length === snapshot.nodes.length) return false;
    const overview = constellationView(snapshot.nodes, snapshotLinks, null, null, undefined, snapshot.view);
    const visible = new Set(overview.nodes.map(node => node.id));
    return displayNodes.some(node => !visible.has(node.id));
  }, [nodes, snapshot, displayNodes]);
  const layoutCore = activeExpandedCore ?? cores.find(core => selected && core.members.has(selected))?.hub ?? (exposesHiddenMembers ? "*" : null);
  if (groupRequest === appliedGroupRequest && expandedCore && !activeExpandedCore) {
    setExpandedCore(null); coreReturn.current = null; pendingReturn.current = null; restoringCoreReturn.current = null;
  }
  const retainedLinks = useRef(new Map<string, PositionedLink[]>());
  const data = useMemo(() => {
    const nodes = displayNodes.map(node => ({ ...node })), byId = new Map(nodes.map(node => [node.id, node]));
    const next = new Map<string, PositionedLink[]>();
    const links = visualLinks.map(link => {
      const key = JSON.stringify([link.source, link.target, link.kind, link.current]);
      const occurrences = next.get(key) ?? [];
      const current = { ...link, source: byId.get(link.source)!, target: byId.get(link.target)! };
      const retained = retainedLinks.current.get(key)?.[occurrences.length] ?? current;
      // Keep every occurrence and its line/arrow geometry. Resolve endpoints
      // now so a live retained edge never temporarily points at string IDs.
      Object.assign(retained, current); occurrences.push(retained); next.set(key, occurrences); return retained;
    });
    retainedLinks.current = next;
    return { nodes, links };
  }, [displayNodes, visualLinks]);
  const modelPositions = useMemo(() => new Map(nodes.map(node => [node.id, node])), [nodes]);
  const dragPositions = useRef<{ nodes: PositionedNode[] | null; revision: number }>({ nodes: null, revision: -1 });
  const motionClock = useRef<StarClock>({ seconds: 0, lastTime: null });
  const motionReduced = useRef(reduced); motionReduced.current = reduced;
  const resources = useMemo(() => {
    // ForceGraph disposes every removed object's resources, including borrowed
    // materials/textures shared by other stars. Their lifetime belongs here.
    const retained = new Map<{ dispose(): void }, () => void>();
    const retain = <T extends { dispose(): void }>(resource: T): T => {
      if (!retained.has(resource)) {
        retained.set(resource, resource.dispose.bind(resource));
        resource.dispose = () => {};
      }
      return resource;
    };
    const release = (resource: { dispose(): void }) => {
      const dispose = retained.get(resource);
      retained.delete(resource); dispose?.();
    };
    return { retain, release, dispose: () => { for (const resource of retained.keys()) release(resource); },
      geometry: retain(new PlaneGeometry(1, 1)), star: retain(starMaterial()), light: retain(cosmicLightMaterial()),
      spriteGeometry: null as Sprite["geometry"] | null,
      marker: retain(texture("marker")), selection: retain(texture("selection")), change: retain(texture("change")),
      materials: new Map<string, SpriteMaterial>(), lines: new Map<string, LineBasicMaterial>(),
      summaries: new Map<string, ReturnType<typeof summaryGlyphTexture> & { signature: string; material: SpriteMaterial }>(),
      clouds: new Map<string, { color: Color; count: number; fade: CloudFade }>() };
  }, []);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const chrome = element.querySelector<HTMLElement>(".graph-chrome");
    const tooltipFloor = () => {
      const compact = (chrome?.clientWidth ?? element.clientWidth) <= 520;
      setCompactChrome(compact);
      element.style.setProperty("--graph-help-floor", "28px");
      element.style.setProperty("--graph-chrome-floor", `${(chrome?.offsetHeight ?? 14) + 28}px`);
      element.dataset.chromeStacked = String(compact && !!element.querySelector(".graph-minimap"));
    };
    const observer = new ResizeObserver(entries => {
      const rect = entries.find(entry => entry.target === element)?.contentRect;
      if (rect) setSize({ width: Math.max(1, Math.floor(rect.width)), height: Math.max(1, Math.floor(rect.height)) });
      tooltipFloor();
    });
    observer.observe(element); if (chrome) observer.observe(chrome);
    tooltipFloor(); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let live = true;
    const update = () => { if (live) setLabelFontRevision(value => value + 1); };
    void document.fonts.ready.then(update);
    document.fonts.addEventListener("loadingdone", update);
    return () => { live = false; document.fonts.removeEventListener("loadingdone", update); };
  }, []);
  useEffect(() => () => {
    resources.dispose();
    resources.materials.clear(); resources.lines.clear();
    resources.summaries.clear(); resources.clouds.clear();
  }, [resources]);
  useEffect(() => {
    // ForceGraph replaces old node objects during this commit. Retire absent
    // summary textures on the following frame, after their sprites are gone.
    const frame = requestAnimationFrame(() => {
      for (const [id, glyph] of resources.summaries) if (!glyphMembers.has(id) && !reveal.entering.size && !reveal.retiring.size) {
        resources.release(glyph.material); resources.release(glyph.texture); resources.summaries.delete(id);
      }
      const eligible = new Set(snapshot.nodes.map(node => node.id));
      for (const id of resources.clouds.keys()) if (!eligible.has(id)) resources.clouds.delete(id);
    });
    return () => cancelAnimationFrame(frame);
  }, [glyphMembers, resources, reveal, snapshot.nodes]);
  const ready = size.width > 0 && size.height > 0;
  useEffect(() => {
    const instance = graph.current;
    if (!ready || !instance) return;
    const renderer = instance.renderer();
    const fullRatio = () => Math.min(window.devicePixelRatio, 2);
    renderer.setPixelRatio(fullRatio());
    const context = renderer.getContext();
    const gl = "fenceSync" in context ? context : null;
    let downshiftTimer: number | undefined, restoreTimer: number | undefined, resizeFrame: number | undefined;
    let pendingDraw: WebGLSync | null = null, attemptedDownshift = false;
    const interactionRatio = () => Math.min(fullRatio(), INTERACTIVE_PIXEL_RATIO);
    const clearPendingDraw = () => {
      if (pendingDraw) gl?.deleteSync(pendingDraw);
      pendingDraw = null;
    };
    const resizeForInteraction = () => {
      downshiftTimer = undefined;
      attemptedDownshift = true;
      if (!gl || gl.isContextLost()) return;
      pendingDraw = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!pendingDraw) return;
      // Stop queuing full-resolution renders while the current drawing buffer
      // is still in use. Wait without blocking input on software renderers.
      instance.pauseAnimation();
      gl.flush();
      const deadline = performance.now() + 120;
      const resizeWhenReady = () => {
        if (!pendingDraw) return;
        const status = gl.clientWaitSync(pendingDraw, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED && performance.now() < deadline) {
          resizeFrame = requestAnimationFrame(resizeWhenReady);
          return;
        }
        clearPendingDraw();
        // A delayed frame must not lower the resolution after the quiet timer.
        if (restoreTimer !== undefined && (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED)) {
          renderer.setPixelRatio(interactionRatio());
        }
        resizeFrame = requestAnimationFrame(() => {
          resizeFrame = undefined;
          if (document.visibilityState !== "hidden" && !gl.isContextLost()) instance.resumeAnimation();
        });
      };
      resizeFrame = requestAnimationFrame(resizeWhenReady);
    };
    const restoreResolution = () => {
      if (positions.dragging || positions.settling || positions.layoutMoving || cameraMotion.current.moving) {
        restoreTimer = window.setTimeout(restoreResolution, INTERACTION_QUIET_MS);
        return;
      }
      restoreTimer = undefined;
      attemptedDownshift = false;
      if (renderer.getPixelRatio() !== fullRatio()) renderer.setPixelRatio(fullRatio());
    };
    // Change only the WebGL drawing buffer. Camera coordinates, hit targets,
    // and DOM labels still use the same CSS pixels throughout the gesture.
    noteRenderInteraction.current = () => {
      const ratio = interactionRatio();
      if (restoreTimer === undefined && renderer.getPixelRatio() <= ratio) return;
      if (downshiftTimer === undefined && resizeFrame === undefined && !attemptedDownshift && renderer.getPixelRatio() !== ratio)
        downshiftTimer = window.setTimeout(resizeForInteraction, 0);
      window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(restoreResolution, INTERACTION_QUIET_MS);
    };
    const canvas = renderer.domElement;
    const lost = (event: Event) => { event.preventDefault(); instance.pauseAnimation(); onFailure(); };
    canvas.addEventListener("webglcontextlost", lost);
    return () => {
      noteRenderInteraction.current = null;
      window.clearTimeout(downshiftTimer);
      window.clearTimeout(restoreTimer);
      if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame);
      clearPendingDraw();
      canvas.removeEventListener("webglcontextlost", lost);
    };
  }, [ready, visible, onFailure, positions]);
  useEffect(() => {
    const instance = graph.current;
    if (!ready || !instance) return;
    // Keep the camera and elapsed surface time; only discard the suspended interval.
    motionClock.current.lastTime = null;
    if (!visible || disabled) cursor.current = null;
    if (visible) instance.resumeAnimation(); else instance.pauseAnimation();
    return () => { motionClock.current.lastTime = null; instance.pauseAnimation(); };
  }, [ready, visible, disabled]);
  useEffect(() => {
    const controls = graph.current?.controls() as OrbitControls | undefined;
    if (controls) {
      controls.zoomToCursor = true;
      controls.enableRotate = false;
      controls.enablePan = true;
      controls.screenSpacePanning = true;
      controls.mouseButtons.LEFT = MOUSE.PAN;
      controls.touches.ONE = TOUCH.PAN;
      controls.touches.TWO = TOUCH.DOLLY_PAN;
      controls.autoRotate = rotate;
      controls.autoRotateSpeed = .2;
      controls.enableDamping = !reduced;
    }
  }, [ready, rotate, reduced]);
  const viewKey = nodes.map(n => n.id).sort().join("|");
  useEffect(() => {
    const linked = new Set(snapshotLinks.flatMap(link => [link.source, link.target]));
    const eligible = new Set(semanticNodes.filter(node => knowledge(node) && !linked.has(node.id)).map(node => node.id));
    setSpatialReveal(current => {
      if (!current?.members.size) return current;
      const members = new Set([...current.members].filter(id => eligible.has(id)));
      return members.size === current.members.size ? current : members.size ? { ...current, members } : null;
    });
  }, [semanticNodes, snapshotLinks]);
  useEffect(() => () => { if (spatialCloseTimer.current !== null) window.clearTimeout(spatialCloseTimer.current); }, []);
  // A relationship refresh can change the expanded core without changing node IDs.
  // Dragged coordinates are deliberately excluded so an unchanged refresh keeps the camera.
  const expandedRelationKey = useMemo(() => {
    if (!activeExpandedCore || selected && !selectedPurposeCore) return "";
    const members = cores.find(core => core.hub === activeExpandedCore)?.members;
    return members ? expandedCoreCameraFrame(nodes, links, activeExpandedCore, members)?.key ?? "" : "";
  }, [nodes, links, cores, selected, activeExpandedCore, selectedPurposeCore]);
  const spatialCameraKey = spatialReveal?.members.size ? `${positions.structureEpoch}:${[...spatialReveal.members].sort().join("|")}` : "";
  const cameraKey = `${purposeCore && explorerOpen}:${snapshot.view}:${filteredGroup}:${viewKey}:${selected}:${activeExpandedCore}:${disclosure?.index ?? "all"}:${fit}:${size.width}:${size.height}:${expandedRelationKey}:${spatialCameraKey}:${activeExpandedCore ? minimapRevision : ""}`;
  const cameraRequest = useRef(cameraKey); cameraRequest.current = cameraKey;
  const appliedCamera = useRef("");
  const appliedFit = useRef(fit);
  const plannedCamera = useRef<{ key: string; camera: PerspectiveCamera; target: { x: number; y: number; z: number } } | null>(null);
  const renderKey = JSON.stringify([cameraKey, changedFootprints, positions.groupEpoch]);
  useEffect(() => {
    const instance = graph.current;
    if (!ready || !instance) return;
    const group = cores.find(core => core.hub === layoutCore);
    positions.showCore(layoutCore, performance.now(), reduced, disclosure?.index, disclosure?.visible,
      nodes.length !== snapshot.nodes.length ? { nodes, links, view: snapshot.view } : undefined, group ? {
        key: renderKey,
        resolve: (desired, movable, hub) => {
          const automatic = appliedCamera.current !== cameraKey;
          const bounds = container.current!.getBoundingClientRect();
          const actions = container.current!.querySelector(".graph-core-actions")?.getBoundingClientRect();
          const minimap = container.current!.querySelector(".graph-minimap")?.getBoundingClientRect();
          const sidebar = explorerOpen && window.innerWidth > 900 ? container.current!.closest(".map-workspace")?.querySelector(".map-sidebar")?.getBoundingClientRect() : undefined;
          const insets = coreReadingInsets(size, actions ? { bottom: actions.bottom - bounds.top } : undefined,
            minimap ? { left: minimap.left - bounds.left, top: minimap.top - bounds.top } : undefined);
          if (sidebar) {
            insets.left = Math.max(24, sidebar.right - bounds.left + 24); insets.right = 24;
            // A sidebar uses the horizontal space previously reserved beside the
            // minimap. Reserve its actual vertical footprint in that composition.
            if (minimap) insets.bottom = Math.max(insets.bottom, size.height - minimap.top + bounds.top + 24);
          }
          const plan = planCoreView(desired, movable, hub, {
            camera: instance.camera() as PerspectiveCamera, cameraTarget: (instance.controls() as OrbitControls).target,
            size, automatic, nodes: semanticNodes, links: snapshotLinks, counts: collapsedCounts,
            members: disclosure?.hub === hub ? disclosure.visible : group.members, selected, lod: lodLevelRef.current,
            cohorts: new Map(cores.filter(core => collapsedCounts.has(core.hub)).map(core => [core.hub, [...core.members]])),
            spatial: spatialReveal, locks: new Map([...movedGroups].filter(([, value]) => value.epoch === positions.groupEpoch)),
            reading: purposeCore,
            insets,
          }, (desired, movable, held, plane) => positions.clearLayout(desired, movable, held, plane));
          if (automatic) plannedCamera.current = { key: cameraKey, camera: plan.camera, target: plan.target };
          // The committed view keeps the exact cohorts whose footprints were
          // cleared, even when their translation crosses a spatial cell boundary.
          if (plan.memberships.size) setMovedGroups(previous => {
            const next = new Map(previous);
            for (const [id, members] of plan.memberships) next.set(membershipKey(id, plan.level), { representative: id, members, level: plan.level, epoch: positions.groupEpoch });
            return next;
          });
          return plan.positions;
        },
      } : undefined);
  }, [positions, layoutCore, disclosure, nodes, links, snapshot.nodes.length, snapshotLinks, reduced, ready, semanticNodes,
    cores, collapsedCounts, renderKey, cameraKey, size, selected, spatialReveal, movedGroups, purposeCore, explorerOpen]);
  const positionCamera = useCallback(() => {
    const instance = graph.current;
    if (cameraRequest.current !== cameraKey || !ready || !instance || !nodes.length || positions.dragging || appliedCamera.current === cameraKey) return;
    const hadCamera = Boolean(appliedCamera.current);
    appliedCamera.current = cameraKey;
    // Fitting a sidebar group frames its disclosure; fitting the full view resets it.
    const fitChanged = appliedFit.current !== fit && !filteredGroup;
    appliedFit.current = fit;
    if (!fitChanged && pendingReturn.current) {
      const pose = pendingReturn.current; pendingReturn.current = null;
      moveCamera(pose.position, pose.target, reduced ? 0 : REVEAL_DURATION);
      return;
    }
    // Empty members denotes a spatial return. Its own camera motion owns this interval.
    if (!fitChanged && spatialReveal && !spatialReveal.members.size) return;
    // Frame the settled target while nodes travel there; framing their current
    // positions would zoom into the still-collapsed core and then jump outward.
    const cameraNodes = nodes.map(node => ({ ...node, ...(positions.layoutTarget(node.id) ?? {}) }));
    const cameraDisplayNodes = semanticNodes.map(node => ({ ...node, ...(positions.layoutTarget(node.id) ?? {}) }));
    const target = fitChanged ? null : cameraNodes.find(n => n.id === (selected ?? activeExpandedCore));
    const planned = plannedCamera.current;
    if (target && !fitChanged && planned?.key === cameraKey) {
      moveCamera({ x: planned.camera.position.x, y: planned.camera.position.y, z: planned.camera.position.z }, planned.target, reduced ? 0 : 650);
      return;
    }
    if (target && selected && !selectedPurposeCore) {
      // Selection reveals the rotating surface while preserving any closer
      // user zoom and the current viewing direction, including deep links.
      const camera = instance.camera() as PerspectiveCamera;
      const controls = instance.controls() as OrbitControls;
      const offset = camera.position.clone().sub(controls.target);
      const distance = focusedCameraDistance(offset.length(), size.height, camera.projectionMatrix.elements[5]);
      if (offset.lengthSq() < 1e-9) offset.set(0, 0, 1);
      offset.normalize().multiplyScalar(distance);
      moveCamera({ x: target.x + offset.x, y: target.y + offset.y, z: target.z + offset.z }, { x: target.x, y: target.y, z: target.z }, reduced ? 0 : 650);
      return;
    }
    if (spatialReveal?.members.size && !fitChanged) {
      const members = cameraNodes.filter(node => spatialReveal.members.has(node.id));
      if (members.length) {
        const center = members.reduce((sum, node) => ({ x: sum.x + node.x / members.length, y: sum.y + node.y / members.length, z: sum.z + node.z / members.length }), { x: 0, y: 0, z: 0 });
        const radius = Math.max(...members.map(node => Math.hypot(node.x - center.x, node.y - center.y, node.z - center.z))) + 6;
        const frame = spatialCameraFrame(instance.camera() as PerspectiveCamera, (instance.controls() as OrbitControls).target, { center, radius }, size);
        moveCamera(frame.position, frame.target, reduced ? 0 : 650);
        return;
      }
    }
    if (target && activeExpandedCore) {
      const members = cores.find(core => core.hub === activeExpandedCore)?.members;
      if (members) {
        const frame = expandedCoreCameraFrame(cameraNodes, links, activeExpandedCore,
          disclosure?.hub === activeExpandedCore ? disclosure.visible : members);
        const radius = frame?.radius ?? 18;
        const camera = instance.camera() as PerspectiveCamera;
        const controls = instance.controls() as OrbitControls;
        const vertical = camera.fov * Math.PI / 180;
        const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * size.width / size.height);
        // Fit large cores, but do not magnify a compact page until ordinary
        // 31-unit layout steps look like stretched links. Manual zoom stays free.
        const distance = coreCameraDistance(radius * 1.15 / Math.sin(Math.min(vertical, horizontal) / 2),
          size.height, camera.projectionMatrix.elements[5], camera.position.distanceTo(controls.target));
        const offset = camera.position.clone().sub(controls.target);
        if (offset.lengthSq() < 1e-9) offset.set(0, 0, 1);
        offset.normalize().multiplyScalar(distance);
        const center = frame?.center ?? target;
        moveCamera({ x: center.x + offset.x, y: center.y + offset.y, z: center.z + offset.z }, { x: center.x, y: center.y, z: center.z }, reduced ? 0 : 650);
        return;
      }
    }
    const overviewNodes = fitChanged ? constellationView(cameraNodes, links, null, null, undefined, snapshot.view).nodes : cameraDisplayNodes;
    const bounds = overviewNodes.reduce((b, n) => ({ minX: Math.min(b.minX, n.x), maxX: Math.max(b.maxX, n.x), minY: Math.min(b.minY, n.y), maxY: Math.max(b.maxY, n.y), minZ: Math.min(b.minZ, n.z), maxZ: Math.max(b.maxZ, n.z) }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity });
    const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, z: (bounds.minZ + bounds.maxZ) / 2 };
    const lookAt = target ?? center;
    const radius = Math.max(18, ...overviewNodes.map(n => Math.hypot(n.x - lookAt.x, n.y - lookAt.y, n.z - lookAt.z) + 6));
    const camera = instance.camera() as PerspectiveCamera;
    const vertical = camera.fov * Math.PI / 180;
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * size.width / size.height);
    const fitDistance = radius * 1.15 / Math.sin(Math.min(vertical, horizontal) / 2);
    const offset = hadCamera && !fitChanged ? camera.position.clone().sub((instance.controls() as OrbitControls).target) : new Vector3(0, 0, 1);
    if (offset.lengthSq() < 1e-9) offset.set(0, 0, 1);
    // A view already packed to the viewport's shape is reframed by its width and height along the camera axes;
    // a bounding sphere would zoom that wide view out until its fixed-size glyphs collide. A new view keeps the sphere.
    const forward = offset.clone().normalize().negate(), right = new Vector3().crossVectors(forward, camera.up).normalize();
    const up = new Vector3().crossVectors(right, forward).normalize(), relative = new Vector3();
    const boxFrom = (origin: { x: number; y: number; z: number }) => {
      let halfWidth = 18, halfHeight = 18, nearest = 0;
      for (const n of overviewNodes) {
        relative.set(n.x - origin.x, n.y - origin.y, n.z - origin.z);
        halfWidth = Math.max(halfWidth, Math.abs(relative.dot(right)) + 6); halfHeight = Math.max(halfHeight, Math.abs(relative.dot(up)) + 6);
        nearest = Math.max(nearest, -relative.dot(forward));
      }
      return nearest + 1.15 * Math.max(halfWidth / Math.tan(horizontal / 2), halfHeight / Math.tan(vertical / 2));
    };
    const packedView = framedOverview.current === `${positions.structureEpoch}:${snapshot.view}:${viewKey}:${fit}` && hadCamera && !fitChanged && right.lengthSq() > .5;
    // A size change on a packed view (a status row appearing during refresh) keeps the camera while the view still fits.
    const controlsTarget = (instance.controls() as OrbitControls).target;
    if (packedView && boxFrom(controlsTarget) <= camera.position.distanceTo(controlsTarget) + 1e-6) return;
    const framing = packedView ? boxFrom(lookAt) : fitDistance;
    // Keep the pixel-sized lattice from being magnified when it fits the viewport.
    // Larger graphs still fit in the initial overview.
    const firstOverview = positions.hasCompactInitialLayout && fit === 0 && nodes.length === snapshot.nodes.length;
    const distance = firstOverview ? Math.max(framing, size.height * camera.projectionMatrix.elements[5] / 2) : framing;
    offset.normalize().multiplyScalar(distance);
    // Establish the overview before packing fixed-size glyphs in its screen plane.
    moveCamera({ x: lookAt.x + offset.x, y: lookAt.y + offset.y, z: lookAt.z + offset.z }, lookAt, 0);
  }, [ready, cameraKey, viewKey, nodes, semanticNodes, links, selected, filteredGroup, activeExpandedCore, cores, disclosure, reduced, size, positions, fit, snapshot.nodes.length, snapshot.view, spatialReveal, selectedPurposeCore, moveCamera]);
  useEffect(() => {
    const canvas = graph.current?.renderer().domElement;
    const owner = canvas?.ownerDocument;
    // ForceGraph emits a document-only touch release with no pointer ID. OrbitControls
    // must release the original drag pointer, including when DragControls ends on leave.
    const releaseControlPointer = (event: PointerEvent) => {
      const input = controlPointer.current;
      if (input && !event.isTrusted && event.target === owner && event.pointerType === "touch" && event.pointerId === 0) {
        event.stopImmediatePropagation(); controlPointer.current = null;
        owner?.dispatchEvent(new PointerEvent("pointerup", input));
      }
    };
    const clearControlPointer = (event: PointerEvent) => {
      activePointers.current.delete(event.pointerId);
      if (event.pointerId === controlPointer.current?.pointerId) controlPointer.current = null;
      if (event.pointerId === pointer.current?.pointerId) pointer.current = null;
    };
    owner?.addEventListener("pointerup", releaseControlPointer, true);
    // Clear after canvas DragControls dispatches its compatibility release.
    window.addEventListener("pointerup", clearControlPointer);
    window.addEventListener("pointercancel", clearControlPointer);
    const releaseKey = (event: KeyboardEvent) => { navigationKeys.current.delete(event.key); };
    window.addEventListener("keyup", releaseKey);
    const cancel = () => {
      navigationKeys.current.clear();
      allowDrag.current = false;
      const moved = positions.dragMoved, individual = draggedSummary.current ? null : dragged.current;
      positions.cancel();
      if (draggedSummary.current && moved && draggedSummary.current.epoch === positions.groupEpoch) {
        const group = draggedSummary.current;
        setMovedGroups(current => new Map(current).set(membershipKey(group.id, group.level), { representative: group.id, members: group.members, level: group.level, epoch: group.epoch }));
      }
      if (individual && moved) setMovedGroups(current => new Map([...current].filter(([, group]) => !group.members.includes(individual))));
      dragged.current = null; draggedSummary.current = null; summaryHalo.current = null; frozenSpatial.current = null; setDraggingId(null);
      gesture.current.cancel();
      // DragControls handles pointerup/leave but has no pointercancel listener.
      const input = controlPointer.current ?? pointer.current;
      const inputs = new Map(activePointers.current);
      if (input) inputs.set(input.pointerId, input.pointerType);
      for (const [pointerId, pointerType] of inputs) canvas?.dispatchEvent(new PointerEvent("pointerup", { pointerId, pointerType, bubbles: true }));
      pointer.current = null; controlPointer.current = null; activePointers.current.clear();
    };
    window.addEventListener("blur", cancel);
    canvas?.addEventListener("pointercancel", cancel);
    if (!visible || disabled) cancel();
    return () => {
      window.removeEventListener("blur", cancel); canvas?.removeEventListener("pointercancel", cancel); cancel();
      owner?.removeEventListener("pointerup", releaseControlPointer, true);
      window.removeEventListener("pointerup", clearControlPointer); window.removeEventListener("pointercancel", clearControlPointer);
      window.removeEventListener("keyup", releaseKey);
      controlPointer.current = null; activePointers.current.clear();
    };
  }, [ready, positions, snapshot, nodes, visible, disabled, fit]);
  const dragNode = (node: PositionedNode) => {
    const instance = graph.current;
    if (!allowDrag.current || disabled || !instance) return;
    if (!positions.dragging) {
      const camera = instance.camera(), controls = instance.controls() as OrbitControls;
      const origin = nodes.find(n => n.id === node.id)!;
      const depth = -new Vector3(origin.x, origin.y, origin.z).applyMatrix4(camera.matrixWorldInverse).z;
      const projectionY = camera.projectionMatrix.elements[5];
      const unitsPerPixel = 2 * Math.max(.001, depth) / (size.height * projectionY);
      const viewport = () => ({ width: container.current?.clientWidth || size.width, height: container.current?.clientHeight || size.height });
      const group = spatialGroups.get(node.id);
      const cohorts = new Map<string, readonly string[]>([
        ...[...spatialGroups].map(([id, value]) => [id, value.members] as const),
        ...cores.filter(core => collapsedCounts.has(core.hub)).map(core => [core.hub, [...core.members]] as const),
      ]);
      summaryHalo.current = group || collapsedCounts.has(node.id)
        ? { id: node.id, startedAt: performance.now(), releasedAt: null, releaseScale: 1 } : null;
      const plane = { ...screenPlane(camera, viewport, selected, summaryCounts),
        visible: displayNodes.map(value => value.id), cohorts };
      if (group) {
        draggedSummary.current = { id: node.id, members: group.members, level: spatialLevel, epoch: positions.groupEpoch };
        frozenSpatial.current = spatial;
        positions.beginGroup(node.id, group.members, unitsPerPixel, plane);
      } else positions.begin(node.id, unitsPerPixel, plane);
      if (positions.dragging) { dragged.current = node.id; setDraggingId(node.id); }
      cameraMotion.current.stop();
      controls.autoRotate = false;
      hoveredId.current = null; setHover(null);
    }
    // The callback already contains the new 3D position; its drag-end delta has the opposite sign.
    positions.move(node.id, node);
    if (positions.dragging) noteRenderInteraction.current?.();
    for (const rendered of data.nodes) fixPosition(rendered, modelPositions.get(rendered.id)!);
    // DragControls has already reset the graph's countdown before invoking us.
    dragPositions.current.nodes = data.nodes;
    dragPositions.current.revision = positions.revision;
  };
  useEffect(() => {
    const layer = labelLayer.current;
    if (!ready || !graph.current || !layer || !visible) return;
    const elements = [...layer.children] as HTMLElement[];
    const measuring = elements.find(element => element !== document.activeElement);
    if (!measuring) return;
    const labels = new Map(displayNodes.map(node => [node.id, {
      node, ...nodePresentation(node, true),
      status: `${kindName[node.kind]}${!active(node) ? ` · ${stateName(node)}` : ""}${node.changed ? " · 변경" : ""}`,
    }]));
    const content = (id: string) => {
      const label = labels.get(id)!;
      const summary = collapsedCounts.has(id) || spatialCounts.has(id);
      const groupName = summary || label.node.kind === "subject" || label.node.kind === "folder";
      return { summary, title: groupTitle(label.node), subtitle: summary ? "끌어서 함께 이동하고, 눌러 펼칩니다." : label.subtitle,
        status: summary ? "" : label.status,
        className: `node-label ${active(label.node) ? "" : "inactive"}${summary ? " interactive group-summary" : ""}${groupName ? " group-name" : ""}` };
    };
    const fill = (element: HTMLElement, id: string, detailed = false) => {
      const { summary, title, subtitle: subtitleText, status, className } = content(id);
      element.dataset.nodeId = id;
      element.className = className + (detailed ? "" : " compact");
      element.children[0].textContent = title;
      const count = summary && title.match(/ · \d+개$/);
      if (count) {
        element.children[0].textContent = title.slice(0, -count[0].length);
        const value = document.createElement("span"); value.className = "group-count"; value.textContent = count[0];
        element.children[0].append(value);
      }
      const subtitle = element.children[1] as HTMLElement;
      subtitle.textContent = subtitleText; subtitle.hidden = !subtitle.textContent;
      element.children[2].textContent = status;
      if (summary) {
        element.setAttribute("role", "button"); element.setAttribute("aria-label", `${element.children[0].textContent}, 별을 끌어 함께 이동하거나 눌러 펼치기`);
        element.setAttribute("aria-hidden", "true"); element.tabIndex = -1;
      } else {
        element.removeAttribute("role"); element.removeAttribute("aria-label");
        element.setAttribute("aria-hidden", "true"); element.tabIndex = -1;
      }
    };
    // Cache literal dimensions; batch cache misses so each read does not
    // force another compact/detail layout. Painted slots remain untouched.
    const dimensions = new Map<string, { compact: LabelSize; detail: LabelSize }>();
    const context = `${window.innerWidth}:${window.innerHeight}:${window.devicePixelRatio}:${labelFontRevision}`;
    if (measuredLabels.current.source !== snapshot.nodes || measuredLabels.current.context !== context)
      measuredLabels.current = { source: snapshot.nodes, context, values: new Map() };
    const measurements = measuredLabels.current.values;
    const capacity = Math.max(MAX_VISIBLE_LABELS * 4, snapshot.nodes.length * 4);
    const measure = (element: HTMLElement): MeasuredLabelSize => {
      const box = element.getBoundingClientRect();
      // Keep both original rounding rules; canvas width selects the result.
      return { ceil: { width: Math.ceil(box.width), height: Math.ceil(box.height) }, rounded: { width: element.offsetWidth, height: element.offsetHeight } };
    };
    const rounding = size.width <= 700 ? "ceil" : "rounded";
    const assign = (id: string, value: MeasuredLabel) => dimensions.set(id, { compact: value.compact[rounding], detail: value.detail[rounding] });
    const pending: { id: string; key: string }[] = [];
    for (const node of displayNodes) {
      const text = content(node.id);
      const key = JSON.stringify([node.id, text.className, text.title, text.subtitle, text.status]);
      const value = measurements.get(key);
      if (value) assign(node.id, value);
      else pending.push({ id: node.id, key });
    }
    if (pending.length) {
      const pool: HTMLElement[] = [];
      try {
        // Same parent, CSS and coordinates as the old measuring slot. This
        // bounded pool is removed synchronously before the browser can paint.
        for (let index = 0; index < Math.min(pending.length, MAX_VISIBLE_LABELS) * 2; index++) {
          const element = measuring.cloneNode(true) as HTMLElement;
          pool.push(element);
          element.hidden = false; element.style.visibility = "hidden";
          element.setAttribute("aria-hidden", "true"); element.tabIndex = -1;
          layer.append(element);
        }
        for (let start = 0; start < pending.length; start += MAX_VISIBLE_LABELS) {
          const count = Math.min(MAX_VISIBLE_LABELS, pending.length - start);
          for (let index = 0; index < pool.length; index++) pool[index].hidden = index >= count * 2;
          for (let index = 0; index < count; index++) {
            fill(pool[index * 2], pending[start + index].id, false);
            fill(pool[index * 2 + 1], pending[start + index].id, true);
          }
          for (let index = 0; index < count; index++) {
            const { id, key } = pending[start + index];
            const value = { compact: measure(pool[index * 2]), detail: measure(pool[index * 2 + 1]) };
            measurements.set(key, value);
            if (measurements.size > capacity) measurements.delete(measurements.keys().next().value!);
            assign(id, value);
          }
        }
      } finally { for (const element of pool) element.remove(); }
    }
    let lastProjection = "", lastPositions = -1, refreshLabels = true;
    let lastScene: { node: PositionedNode; x: number; y: number; z: number }[] = [];
    const chrome = () => {
      const origin = layer.getBoundingClientRect();
      return [...(container.current?.closest(".map-workspace")?.querySelectorAll<HTMLElement>(".map-sidebar, .graph-minimap, .graph-core-actions, .graph-core-close, .graph-instructions, .graph-group-navigation.with-keys, .graph-group-target.core-name, .graph-group-target:focus") ?? [])]
        // Closed details can retain descendant layout boxes. Only painted chrome can obstruct a label.
        .filter(element => element.offsetWidth && element.offsetHeight && !element.closest("details:not([open])"))
        .map(element => { const box = element.getBoundingClientRect(); return { left: box.left - origin.left, top: box.top - origin.top, right: box.right - origin.left, bottom: box.bottom - origin.top }; });
    };
    const degrees = new Map<string, number>();
    for (const link of displayLinks) if (!["subject", "topic", "area", "parent"].includes(link.kind)) {
      for (const id of [String(endpoint(link.source)), String(endpoint(link.target))]) degrees.set(id, (degrees.get(id) ?? 0) + 1);
    }
    // Rebind when the displayed topology changes; renderer objects can survive a page.
    for (const link of data.links) for (const key of ["__lineObj", "__arrowObj"]) {
      const object = (link as unknown as Record<string, Object3D>)[key];
      if (object) object.userData.revealFade = false;
    }
    const projected = new Vector3();
    const draw = () => {
      const instance = graph.current;
      // Layout preparation has committed and ForceGraph has ticked its objects.
      // Establish this view before its first GPU frame, rather than two RAFs later.
      positionCamera();
      const pose = cameraMotion.current.advance(performance.now());
      if (pose) writeCamera(pose);
      if (!cameraMotion.current.moving && !pendingReturn.current) restoringCoreReturn.current = null;
      // Built-in uniforms need distinct materials for independently fading objects.
      for (const link of data.links) for (const [key, opacity] of [["__lineObj", link.kind === "subject" || link.kind === "parent" || link.kind === "topic" || link.kind === "area" ? .22 : .65], ["__arrowObj", 1.95]] as const) {
        const object = (link as unknown as Record<string, Object3D>)[key] as (Object3D & { material?: { opacity: number } }) | undefined;
        if (!object?.material || object.userData.revealFade) continue;
        object.userData.revealFade = true;
        const from = String(endpoint(link.source)), to = String(endpoint(link.target));
        const degree = Math.max(degrees.get(from) ?? 0, degrees.get(to) ?? 0);
        const relationship = ["related", "reference", "evidence"].includes(link.kind);
        const outline = outlineLinks.has(linkKey({ ...link, source: from, target: to }));
        const resting = allConnections ? Math.max(.3, .6 / Math.sqrt(Math.max(1, degree / 2))) : outline ? .5 : .025;
        object.onBeforeRender = () => { if (object.material) {
          const focus = dragged.current ?? selectedId.current ?? hoveredId.current;
          const lineEmphasis = focus === from || focus === to ? .82 : focus ? (allConnections || outline ? .12 : .015) : resting;
          // Focused connections remain readable even when their other endpoint is outside the page.
          const reading = focus === from || focus === to ? 1 : Math.min(readingOpacity(readingMembersRef.current, from, hoveredId.current), readingOpacity(readingMembersRef.current, to, hoveredId.current));
          const emphasis = (relationship ? lineEmphasis * (key === "__arrowObj" ? 3 : 1) : opacity) * reading;
          const now = performance.now();
          const fade = object.userData.edgeEmphasis ??= { value: emphasis, at: now };
          fade.value = reduced ? emphasis : emphasis + (fade.value - emphasis) * Math.exp(-Math.min(50, Math.max(0, now - fade.at)) / 120);
          fade.at = now;
          object.material.opacity = fade.value * Math.min(revealOpacity(revealRef.current, from, now), revealOpacity(revealRef.current, to, now));
        } };
      }
      instance?.camera().updateMatrixWorld();
      positions.advance(performance.now(), reduced);
      advanceStarClock(motionClock.current, performance.now(), reduced);
      if (positions.settling) settleMovingRef.current = true;
      if (positions.layoutMoving || positions.settling || positions.dragging) movingRef.current = true;
      else if (movingRef.current) {
        movingRef.current = false;
        if (settleMovingRef.current) {
          const byId = new Map(nodes.map(node => [node.id, node]));
          const shifted = [...spatialGroups].filter(([, group]) => {
            const center = group.members.reduce((sum, id) => {
              const node = byId.get(id)!;
              return { x: sum.x + node.x / group.members.length, y: sum.y + node.y / group.members.length, z: sum.z + node.z / group.members.length };
            }, { x: 0, y: 0, z: 0 });
            return Math.hypot(center.x - group.center.x, center.y - group.center.y, center.z - group.center.z) > .001;
          });
          if (shifted.length) setMovedGroups(previous => {
            const next = new Map(previous);
            for (const [id, group] of shifted) next.set(membershipKey(id, spatialLevel), { representative: id, members: group.members, level: spatialLevel, epoch: positions.groupEpoch });
            return next;
          });
        }
        settleMovingRef.current = false;
        setSettledRevision(value => value + 1);
      }
      if (instance && lastPositions !== positions.revision) {
        lastPositions = positions.revision;
        const dragAlreadyCopied = positions.dragging && dragPositions.current.nodes === data.nodes &&
          dragPositions.current.revision === lastPositions;
        if (!dragAlreadyCopied) {
          for (const node of data.nodes) fixPosition(node, modelPositions.get(node.id)!);
          // With cooldownTicks=0 this refreshes objects/edges without a simulation tick.
          instance.d3ReheatSimulation();
        }
      }
      const controls = instance?.controls() as OrbitControls | undefined;
      const focusedElement = document.activeElement instanceof HTMLElement && document.activeElement.matches(".graph-group-target") && container.current?.contains(document.activeElement) ? document.activeElement : null;
      const focusedSummary = focusedElement?.dataset.nodeId ?? null;
      if (controls) controls.autoRotate = rotate && !focusedSummary && !pointer.current && !navigationKeys.current.size && !positions.dragging && !positions.settling && !positions.layoutMoving && !cameraMotion.current.moving && controls.enabled;
      const camera = instance?.camera();
      if (camera) {
        camera.updateMatrixWorld();
        const distance = camera.position.distanceTo((instance!.controls() as OrbitControls).target);
        const scale = size.height * camera.projectionMatrix.elements[5] / (2 * distance);
        const zoom = overviewZoom.current;
        if (Number.isFinite(scale) && scale > 0 && Math.abs(scale - zoom.scale) > Math.max(scale, zoom.scale) * 1e-5) {
          zoom.scale = scale; zoom.changedAt = performance.now();
        }
        if (!positions.dragging && !positions.layoutMoving && !cameraMotion.current.moving && size.height > 0) {
          const next = nucleusLevel(LAYOUT_WORLD_SPACING * scale, lodLevelRef.current);
          if (next !== lodLevelRef.current) {
            lodLevelRef.current = next; hoveredId.current = null; setHover(null); setLodLevel(next);
          }
        }
        if (!selected && !activeExpandedCore && !spatialReveal?.members.size &&
          spatialLevel === lodLevelRef.current && appliedCamera.current === cameraKey &&
          !positions.dragging && !positions.settling && !positions.layoutMoving && !cameraMotion.current.moving && !reveal.retiring.size) {
          const cohorts = new Map([...glyphMembers].map(([id, members]) => [id, members.map(member => member.id)]));
          // Compact a new view once. Zoom/LOD only reveals the existing world positions.
          const packingKey = JSON.stringify([positions.structureEpoch, viewKey]);
          const footprintKey = `${changedFootprints}:${size.width}:${size.height}`;
          if (packedOverview.current.epoch !== positions.structureEpoch) packedOverview.current = { epoch: positions.structureEpoch, views: new Set() };
          const overviewChanged = !packedOverview.current.views.has(packingKey);
          if (performance.now() - zoom.changedAt >= 150 && (overviewChanged || zoom.checkedFootprints !== footprintKey)) {
            const discs = displayNodes.map(node => {
              projected.set(node.x, node.y, node.z).applyMatrix4(camera.matrixWorldInverse);
              const depth = -projected.z, pixels = nodeScreenSize(node.kind, depth, size.height, camera.projectionMatrix.elements[5]);
              const body = nodeVisualRadius(pixels, false, node.changed, summaryCounts.get(node.id));
              projected.applyMatrix4(camera.projectionMatrix);
              return { id: node.id, x: projected.x * size.width / 2, y: -projected.y * size.height / 2, depth, radius: body };
            });
            // Content footprints or a resized viewport may need clearance, without rebuilding a settled shape.
            const overlap = discs.some((a, index) => discs.slice(index + 1).some(b =>
              Math.hypot(a.x - b.x, a.y - b.y) < a.radius + b.radius + 6 - .01));
            const packed = (overviewChanged || overlap) && positions.packOverview(discs, displayLinks, cohorts, {
              right: new Vector3().setFromMatrixColumn(camera.matrixWorld, 0),
              up: new Vector3().setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(-1),
              worldPerPixel: depth => 2 * depth / (size.height * camera.projectionMatrix.elements[5]),
            }, performance.now(), reduced, overviewChanged);
            if (packed) framedOverview.current = `${positions.structureEpoch}:${snapshot.view}:${viewKey}:${fit}`;
            if (packed || !overlap) {
              // Ungrouped views also compact once; a later first nucleus uses
              // the same coordinates instead of restarting the layout.
              packedOverview.current.views.add(packingKey);
              zoom.checkedFootprints = footprintKey;
            }
            if (packed) {
              const frameKey = `${positions.structureEpoch}:${snapshot.view}:${viewKey}`;
              if (overviewChanged && overviewFrameKey.current !== frameKey) {
                overviewFrameKey.current = frameKey;
                const frame = overviewFrame(camera as PerspectiveCamera, (instance!.controls() as OrbitControls).target,
                  displayNodes.map(node => ({ ...node, ...(positions.layoutTarget(node.id) ?? node) })), size, {
                    radius: (node, depth) => nodeVisualRadius(nodeScreenSize(node.kind, depth, size.height, camera.projectionMatrix.elements[5]), false, node.changed, summaryCounts.get(node.id)),
                    obstacles: chrome(),
                  });
                if (frame) moveCamera(frame.position, frame.target, reduced ? 0 : REVEAL_DURATION);
              }
              setMovedGroups(previous => {
                const next = new Map(previous);
                for (const [id, group] of spatialGroups) next.set(membershipKey(id, spatialLevel), { representative: id, members: group.members, level: spatialLevel, epoch: positions.groupEpoch });
                return next;
              });
            }
          }
        }

      }
    };
    const scene = graph.current!.scene(), renderedSize = new Vector2();
    let live = true;
    const projectLabels = (renderer: WebGLRenderer, camera: Camera) => {
      if (!live) return;
      renderer.getSize(renderedSize);
      const size = { width: renderedSize.x, height: renderedSize.y };
      const focusedElement = document.activeElement instanceof HTMLElement && document.activeElement.matches(".graph-group-target") && container.current?.contains(document.activeElement) ? document.activeElement : null;
      const focusedSummary = focusedElement?.dataset.nodeId ?? null;
      // These are the objects and matrices just drawn, rather than model
      // coordinates which may already be advancing toward the next layout tick.
      const renderedNodes: { node: PositionedNode; x: number; y: number; z: number }[] = [];
      // A replacement data array may not have __threeObj bindings yet, while
      // the scene still draws its retained Groups. Join the drawn scene by id.
      scene.traverseVisible(object => {
        const node = labels.get(object.userData.nodeId)?.node;
        if (!node) return;
        const matrix = object.matrixWorld.elements;
        renderedNodes.push({ node, x: matrix[12], y: matrix[13], z: matrix[14] });
      });
      const obstacles = chrome();
      const key = `${size.width}:${size.height}|${camera.matrixWorld.elements.join(",")}|${camera.projectionMatrix.elements.join(",")}|${hoveredId.current}|${focusedSummary}|${dragged.current}|${positions.revision}|${JSON.stringify(obstacles)}`;
      // The drawn stars can change even when the camera and model revision
      // don't. Compare the ordered snapshot without serializing every point.
      const equal = (a: number, b: number) => a === b || Number.isNaN(a) && Number.isNaN(b);
      if (key !== lastProjection || renderedNodes.length !== lastScene.length || renderedNodes.some((value, index) => {
        const prior = lastScene[index];
        return value.node.id !== prior.node.id || !equal(value.x, prior.x) || !equal(value.y, prior.y) || !equal(value.z, prior.z);
      })) {
        lastProjection = key;
        lastScene = renderedNodes;
        const candidates = renderedNodes.map(({ node, x, y, z }) => {
          projected.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
          const namedGroup = node.kind === "subject" || node.kind === "folder";
          const summary = collapsedCounts.has(node.id) || spatialCounts.has(node.id) || namedGroup;
          const pixels = nodeScreenSize(node.kind, -projected.z, size.height, camera.projectionMatrix.elements[5]);
          const radius = nodeVisualRadius(pixels, node.id === selected, node.changed, summaryCounts.get(node.id));
          projected.applyMatrix4(camera.projectionMatrix);
          return { id: node.id, kind: node.kind, active: active(node), summary, importance: collapsedCounts.has(node.id) ? 2 : namedGroup ? 1 : 0, x: (projected.x + 1) * size.width / 2, y: (1 - projected.y) * size.height / 2, depth: projected.z, radius, body: pixels / 2, ...dimensions.get(node.id)![node.id === selected || node.id === focusedSummary || node.id === dragged.current ? "detail" : "compact"] };
        });
        // Mobile name keys follow the actual projected body; they never move a star.
        const markerBoxes: typeof obstacles = [];
        for (const marker of [...(groupMarkerLayer.current?.children ?? [])] as HTMLElement[]) {
          const star = candidates.find(node => node.id === marker.dataset.nodeId);
          marker.hidden = !star || star.depth < -1 || star.depth > 1 || star.x + star.radius < 0 || star.x - star.radius > size.width || star.y + star.radius < 0 || star.y - star.radius > size.height;
          if (!star || marker.hidden) continue;
          const placeAt = (x: number, y: number) => ({ x, y, left: x - 12, top: y - 12, right: x + 12, bottom: y + 12 });
          const places = [[1, -1], [1, 1], [-1, -1], [-1, 1]].map(([dx, dy]) => {
            const x = Math.max(12, Math.min(size.width - 12, star.x + star.radius * .6 * dx));
            const y = Math.max(12, Math.min(size.height - 12, star.y + star.radius * .6 * dy));
            return placeAt(x, y);
          });
          const blockers = [...obstacles, ...markerBoxes];
          const clear = (box: ReturnType<typeof placeAt>) => box.left >= 0 && box.right <= size.width && box.top >= 0 && box.bottom <= size.height &&
            Math.hypot(box.x - star.x, box.y - star.y) <= Math.max(100, star.radius + 24) &&
            blockers.every(other => box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom);
          // A body can sit partly behind chrome after returning to the overview.
          // Keep its key close, just outside the blocking edge, before deferring it.
          const place = places.find(clear) ?? blockers.flatMap(other => [
            placeAt(places[0].x, other.bottom + 12), placeAt(places[0].x, other.top - 12),
            placeAt(other.right + 12, places[0].y), placeAt(other.left - 12, places[0].y),
          ]).sort((a, b) => Math.hypot(a.x - star.x, a.y - star.y) - Math.hypot(b.x - star.x, b.y - star.y)).find(clear);
          marker.hidden = !place;
          if (!place) continue;
          marker.style.left = `${place.x}px`; marker.style.top = `${place.y}px`;
          markerBoxes.push(place);
          marker.classList.toggle("active", star.id === hoveredId.current || star.id === focusedSummary);
        }
        const spatialLabels = nucleusLabelIds(candidates, spatialCounts, size.width, size.height);
        const opened = spatialReveal?.members.size ? spatialReveal.members : activeExpandedCore ? cores.find(core => core.hub === activeExpandedCore)?.members : undefined;
        const labelCandidates = candidates.filter(node => !obstacles.some(box => node.x + node.radius > box.left && node.x - node.radius < box.right && node.y + node.radius > box.top && node.y - node.radius < box.bottom) && (!opened || opened.has(node.id) || node.id === activeExpandedCore || node.id === hoveredId.current || node.id === focusedSummary || node.id === selected || node.id === dragged.current) &&
          (!spatialCounts.has(node.id) || (!activeExpandedCore && spatialLabels.has(node.id)) || node.id === hoveredId.current || node.id === focusedSummary) &&
          (!pinnedNames.has(node.id) || node.id === selected || node.id === hoveredId.current || node.id === focusedSummary || node.id === dragged.current));
        const priorityId = focusedSummary ?? dragged.current ?? selected;
        // An opened group or revealed nearby stars show their own titles; other star titles wait.
        const starTitles = opened ? { limit: 0, exempt: opened, reach: readingMembers ? showAllCore ? 38 : 84 : undefined } : { limit: MAX_RESTING_STAR_LABELS };
        const environment = { stars: readingMembers ? candidates.filter(node => readingMembers.has(node.id) || node.id === activeExpandedCore) : candidates, obstacles: [...obstacles, ...markerBoxes], starTitles, restingSummaryGap: size.width <= 700 ? 40 : undefined };
        let visible = visibleLabels(labelCandidates, size.width, size.height, priorityId, hoveredId.current, environment);
        // Expanded metadata must not make an already usable keyboard target disappear.
        const compactFallback = new Set(labelCandidates.filter(node => node.id === priorityId && !visible.some(box => box.id === node.id)).map(node => node.id));
        if (compactFallback.size) visible = visibleLabels(labelCandidates.map(node => compactFallback.has(node.id) ? { ...node, ...dimensions.get(node.id)!.compact } : node), size.width, size.height, priorityId, hoveredId.current, environment);
        const remaining = new Map(visible.map(box => [box.id, box]));
        const assigned = new Map<HTMLElement, (typeof visible)[number]>();
        for (const element of elements) {
          const box = remaining.get(element.dataset.nodeId ?? "");
          if (box) { assigned.set(element, box); remaining.delete(box.id); }
        }
        // Keyboard targets live outside this recycled visual-label pool.
        for (const box of remaining.values()) {
          const slot = elements.find(element => !assigned.has(element));
          if (slot) assigned.set(slot, box);
        }
        for (const element of elements) {
          const box = assigned.get(element);
          // Pointing keeps the title anchored; its metadata lives in the guidance.
          const detailed = !!box && !compactFallback.has(box.id) && (box.id === selected || box.id === focusedSummary || box.id === dragged.current);
          if (box && (refreshLabels || element.dataset.nodeId !== box.id || element.classList.contains("compact") === detailed)) fill(element, box.id, detailed);
          element.hidden = !box;
          element.classList.toggle("hovered", !!box && box.id === hoveredId.current);
          element.classList.toggle("focused", !!box && box.id === focusedSummary);
          if (!box) continue;
          element.style.left = `${box.left}px`; element.style.top = `${box.top}px`;
          const star = candidates.find(node => node.id === box.id)!;
          const leader = labelLeader(star, box);
          const route = box.guide;
          element.classList.toggle("offset-label", !!leader || !!route?.length);
          element.classList.toggle("routed-label", !!route?.length);
          const svg = element.children[3] as SVGSVGElement;
          svg.style.display = route?.length ? "" : "none";
          if (route?.length) {
            svg.children[0].setAttribute("points", [[route[0].x1, route[0].y1], ...route.map(line => [line.x2, line.y2])].map(([x, y]) => `${x - box.left},${y - box.top}`).join(" "));
            svg.children[1].setAttribute("cx", String(route[0].x1 - box.left)); svg.children[1].setAttribute("cy", String(route[0].y1 - box.top));
          }
          element.style.setProperty("--leader-x", `${(leader?.x1 ?? star.x) - box.left}px`);
          element.style.setProperty("--leader-y", `${(leader?.y1 ?? star.y) - box.top}px`);
          element.style.setProperty("--leader-length", `${leader?.length ?? 0}px`);
          element.style.setProperty("--leader-angle", `${leader ? Math.atan2(leader.y2 - leader.y1, leader.x2 - leader.x1) : 0}rad`);
        }
        refreshLabels = false;
      }
      for (const element of elements) {
        const id = element.dataset.nodeId;
        if (id) {
          const opacity = revealOpacity(revealRef.current, id, performance.now());
          element.style.opacity = String(opacity);
          element.style.pointerEvents = revealRef.current.retiring.has(id) ? "none" : "";
          if (revealRef.current.retiring.has(id)) { element.tabIndex = -1; element.setAttribute("aria-hidden", "true"); }
        }
      }
    };
    const before = scene.onBeforeRender, after = scene.onAfterRender;
    const advance: typeof before = function (this: typeof scene, ...args) {
      if (live) draw();
      before.apply(this, args);
    };
    const project: typeof after = function (this: typeof scene, ...args) {
      if (live) projectLabels(args[0], args[2]);
      after.apply(this, args);
    };
    // One render clock owns state progression and its matching DOM projection.
    scene.onBeforeRender = advance; scene.onAfterRender = project;
    return () => {
      live = false;
      if (scene.onBeforeRender === advance) scene.onBeforeRender = before;
      if (scene.onAfterRender === project) scene.onAfterRender = after;
    };
  }, [ready, labelFontRevision, minimapRevision, snapshot.nodes, nodes, modelPositions, displayNodes, displayLinks, outlineLinks, allConnections, collapsedCounts, cores, spatialCounts, spatialGroups, spatialLevel, summaryCounts, changedFootprints, glyphMembers, selected, size, visible, positions, data, reduced, rotate, positionCamera, cameraKey, viewKey, fit, activeExpandedCore, spatialReveal, writeCamera, reveal, groupTitle, pinnedNames, readingMembers, showAllCore]);
  const object = useCallback((node: PositionedNode) => {
    const group = new Group();
    group.userData.nodeId = node.id;
    const material = (kind: "marker" | "selection" | "change" | "hit", color: string, opacity: number) => {
      const key = `${kind}:${color}:${opacity}:${kind === "hit" ? "shared" : node.id}`;
      let value = resources.materials.get(key);
      if (!value) {
        value = resources.retain(new SpriteMaterial({ map: kind === "hit" ? null : resources[kind], color, transparent: true, opacity, depthWrite: false, depthTest: true, sizeAttenuation: false }));
        resources.materials.set(key, value);
      }
      return value;
    };
    const isKnowledge = node.kind === "document" || node.kind === "memory";
    const color = node.kind === "document" || node.kind === "memory" ? starColor(node) : node.taxonomyColor ?? node.color;
    const isSelected = node.id === selected;
    const summary = collapsedCounts.has(node.id) || spatialCounts.has(node.id);
    const summaryPixels = summaryAppearance(summaryCounts.get(node.id) ?? 0).pixels;
    const haloScale = summary ? () => summaryHaloScale(summaryHalo.current, node.id, performance.now(), motionReduced.current) : undefined;
    const contactMotion = () => positions.collisionReaction(node.id, performance.now(), motionReduced.current);
    const fade = () => revealOpacity(revealRef.current, node.id, performance.now()) *
      readingOpacity(readingMembersRef.current, node.id, hoveredId.current);
    group.userData.opacity = fade;
    group.userData.retiring = () => revealRef.current.retiring.has(node.id);
    const members = glyphMembers.get(node.id);
    const lightColor = new Color(starColor(node));
    if (summary && members?.length) {
      lightColor.setRGB(0, 0, 0);
      for (const member of members) lightColor.add(new Color(starColor(member)));
      lightColor.multiplyScalar(1 / members.length);
    }
    if (isKnowledge && !summary) {
      group.add(screenCosmicLight(resources.geometry, resources.light, node, lightColor,
        0, motionClock.current, () => motionReduced.current, fade));
    }
    let cloud = resources.clouds.get(node.id);
    if (summary && members?.length) {
      if (!cloud) {
        const initial = members.some(member => reveal.retiring.has(member.id)) ? 0 : 1;
        cloud = { color: lightColor.clone(), count: summaryCounts.get(node.id) ?? 0,
          fade: { from: initial, to: 1, value: initial, at: performance.now() } };
        resources.clouds.set(node.id, cloud);
      }
      cloud.color.copy(lightColor); cloud.count = summaryCounts.get(node.id) ?? 0;
    }
    if (cloud) {
      const target = summary ? 1 : 0, retained = cloud;
      const opacity = cloudOpacity(retained.fade, target, performance.now(), motionReduced.current);
      if (summary || opacity > 0) group.add(screenCosmicLight(resources.geometry, resources.light, node,
        retained.color, retained.count, motionClock.current, () => motionReduced.current,
        () => fade() * cloudOpacity(retained.fade, target, performance.now(), motionReduced.current), !summary));
    }
    const glyphFade = () => fade() * (cloud ? cloudOpacity(cloud.fade, summary ? 1 : 0, performance.now(), motionReduced.current) : 1);
    if (summary && members?.length) {
      const samples = members.map(member => ({ id: member.id, kind: member.kind, taxonomyColor: member.taxonomyColor, opacity: active(member) ? 1 : .4 }));
      const signature = samples.map(member => `${member.id}:${starColor(member)}:${member.opacity}`).sort().join("|");
      let glyph = resources.summaries.get(node.id);
      if (!glyph) {
        const image = summaryGlyphTexture(node.id, samples);
        glyph = { signature, ...image, texture: resources.retain(image.texture), material: resources.retain(new SpriteMaterial({ map: image.texture, color: "#ffffff", transparent: true, opacity: 1, depthWrite: false, depthTest: true, sizeAttenuation: false })) };
        resources.summaries.set(node.id, glyph);
      } else if (glyph.signature !== signature) {
        const previous = glyph.texture;
        const image = summaryGlyphTexture(node.id, samples);
        glyph.texture = resources.retain(image.texture); glyph.updateMotion = image.updateMotion;
        glyph.material.map = glyph.texture;
        glyph.material.needsUpdate = true;
        glyph.signature = signature;
        resources.release(previous);
      }
      const body = screenSprite(glyph.material, node, "body", false, 0, summaryPixels,
        haloScale && (() => 1 + (haloScale() - 1) * .35),
        () => (contactMotion()?.pulse ?? 0) * .09,
        () => glyph.updateMotion(hoveredId.current === node.id && !!cursor.current && !positions.dragging,
          motionClock.current.seconds, motionReduced.current), glyphFade);
      body.name = "summary-glyph";
      group.add(body);
    } else group.add(isKnowledge
      ? screenStar(resources.geometry, resources.star, node, motionClock.current, () => motionReduced.current, cursor, dragged, summary ? 22 : 0, haloScale, contactMotion, fade)
      : screenSprite(material("marker", color, active(node) ? 1 : .35), node, "body", isSelected, 0, undefined,
        () => (1 + ((haloScale?.() ?? 1) - 1) * 2) * (1 + (contactMotion()?.pulse ?? 0) * .05), undefined, undefined, fade));
    const oldGlyph = !summary && resources.summaries.get(node.id);
    if (oldGlyph && cloud && cloud.fade.value > 0 && !reduced) {
      // Keep the actual count-sized image while it dissolves. The same retained
      // fade brings it back on close, including a reversed disclosure.
      const body = screenSprite(oldGlyph.material, node, "body", false, 0, summaryAppearance(cloud.count).pixels,
        undefined, undefined, undefined, glyphFade);
      body.name = "retiring-summary-glyph";
      const draw = body.onBeforeRender;
      body.onBeforeRender = function (...args) {
        draw.apply(this, args);
        if (body.material.opacity === 0) body.visible = false;
      };
      group.add(body);
    }
    const summaryMetrics = summaryPixels ? nodeScreenMetrics(summaryPixels, isSelected, node.changed) : null;
    if (isSelected) group.add(screenSprite(material("selection", ui.primary, .52), node, "selection", isSelected, 0, summaryMetrics?.selection, undefined, undefined, undefined, fade));
    if (node.changed) group.add(screenSprite(material("change", ui.warning, .9), node, "change", isSelected, 0, summaryMetrics?.change, undefined, undefined, undefined, fade));
    // The invisible plane follows the star and status rings, with a 36px minimum.
    group.add(screenSprite(material("hit", "#ffffff", 0), node, "hit", isSelected, 0, summaryMetrics?.hit, undefined, undefined, undefined, undefined,
      () => revealRef.current.current.has(node.id)));
    // Sprite's default quad is shared globally. Own a byte-identical copy so
    // ForceGraph cannot dispose it on every node replacement or another map.
    for (const child of group.children) if (child instanceof Sprite) {
      resources.spriteGeometry ??= resources.retain(child.geometry.clone());
      child.geometry = resources.spriteGeometry;
    }
    return group;
  }, [resources, selected, collapsedCounts, spatialCounts, spatialReveal, glyphMembers, summaryCounts, positions, activeExpandedCore, reveal, ui]);
  const chooseNode = (id: string) => {
    hoveredId.current = null; setHover(null);
    if (disabled || !revealRef.current.current.has(id)) return;
    if (collapsedCounts.has(id)) {
      if (selected && !onClearSelection()) return;
      // A rapid reopen keeps the overview destination instead of capturing a halfway return pose.
      if (!coreReturn.current) coreReturn.current = restoringCoreReturn.current ?? getCamera()?.pose ?? null;
      restoringCoreReturn.current = null;
      pendingReturn.current = null;
      setSpatialReveal(null);
      setCorePage(0); setShowAllCore(false);
      setExpandedCore(id);
    } else if (spatialGroups.has(id)) {
      const group = spatialGroups.get(id)!, instance = graph.current;
      if (!instance) return;
      if (selected && !onClearSelection()) return;
      if (spatialCloseTimer.current !== null) window.clearTimeout(spatialCloseTimer.current);
      spatialCloseTimer.current = null;
      const camera = instance.camera() as PerspectiveCamera, controls = instance.controls() as OrbitControls;
      const previous = spatialReveal?.members.size ? spatialReveal : null;
      setSpatialReveal({
        members: new Set(group.members), level: Math.max(lodLevelRef.current, previous?.level ?? 0),
        camera: previous?.camera ?? { ...camera.position }, target: previous?.target ?? { ...controls.target },
      });
      const frame = spatialCameraFrame(camera, controls.target, group, size);
      moveCamera(frame.position, frame.target, reduced ? 0 : 650);
    } else {
      coreReturn.current = null;
      restoringCoreReturn.current = null;
      if (!spatialReveal?.members.has(id)) setSpatialReveal(null);
      onSelect(id);
    }
  };
  const closeSpatialReveal = () => {
    if (!spatialReveal?.members.size) return;
    const closing = { ...spatialReveal, members: new Set<string>() };
    setSpatialReveal(closing);
    moveCamera(spatialReveal.camera, spatialReveal.target, reduced ? 0 : 650);
    if (spatialCloseTimer.current !== null) window.clearTimeout(spatialCloseTimer.current);
    spatialCloseTimer.current = window.setTimeout(() => {
      setSpatialReveal(current => current === closing ? null : current);
      spatialCloseTimer.current = null;
    }, reduced ? 0 : REVEAL_DURATION + 16);
  };
  return <div className="graph-canvas"><div className="graph-viewport" data-compact-chrome={compactChrome} ref={container} tabIndex={-1}
    data-label-backdrop={hasDisplayFilters || selected || activeExpandedCore || spatialReveal?.members.size || allConnections ? "protected" : "clear"}
    onKeyDownCapture={event => {
      if (disabled || !(event.target as HTMLElement).closest(".graph-minimap") ||
        !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "Enter", " "].includes(event.key)) return;
      navigationKeys.current.add(event.key);
      if (graph.current) (graph.current.controls() as OrbitControls).autoRotate = false;
    }}
    onBlurCapture={() => { navigationKeys.current.clear(); }}
    onLostPointerCapture={event => { if (pointer.current?.pointerId === event.pointerId) pointer.current = null; }}
    onPointerMoveCapture={event => {
      gesture.current.move(event.pointerId, event.clientX, event.clientY);
      if (!disabled && event.pointerType === "touch" && activePointers.current.size > 1) noteRenderInteraction.current?.();
      hoverPointer.current = event.pointerType === "mouse" || event.pointerType === "pen";
      if (disabled || positions.dragging || (event.pointerType !== "mouse" && event.pointerType !== "pen")) { cursor.current = null; return; }
      const rect = event.currentTarget.getBoundingClientRect();
      cursor.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      // The renderer emits hover only when its hit changes, including during touch.
      if (event.target === graph.current?.renderer().domElement) showRendererHover();
    }}
    onPointerLeave={() => gesture.current.cancel()}
    onPointerOutCapture={event => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      cursor.current = null; hoverPointer.current = false; hoveredId.current = null; setHover(null);
    }}
    onWheelCapture={event => {
      if (event.target !== graph.current?.renderer().domElement) return;
      if (!disabled) noteRenderInteraction.current?.();
      cameraMotion.current.stop(); pendingReturn.current = null; restoringCoreReturn.current = null;
    }}
    onPointerDownCapture={event => {
      hoverPointer.current = event.pointerType === "mouse" || event.pointerType === "pen";
      if (!hoverPointer.current) { hoveredId.current = null; setHover(null); }
      cursor.current = null;
      if (graph.current) (graph.current.controls() as OrbitControls).autoRotate = false;
      allowDrag.current = !positions.layoutMoving && (event.button === 0 || event.pointerType === "touch");
      pointer.current ??= { pointerId: event.pointerId, pointerType: event.pointerType };
      gesture.current.cancel();
      const instance = graph.current, canvas = instance?.renderer().domElement;
      if (canvas && event.target === canvas) {
        cameraMotion.current.stop(); pendingReturn.current = null; restoringCoreReturn.current = null;
        if (activePointers.current.size === 0) controlPointer.current = null;
        if (activePointers.current.size > 0) allowDrag.current = false;
        activePointers.current.set(event.pointerId, event.pointerType);
        const rect = canvas.getBoundingClientRect(), camera = instance!.camera();
        camera.updateMatrixWorld();
        const ray = new Raycaster();
        ray.setFromCamera(new Vector2(2 * (event.clientX - rect.left) / rect.width - 1, 1 - 2 * (event.clientY - rect.top) / rect.height), camera);
        const objects = data.nodes.flatMap(node => (node as PositionedNode & { __threeObj?: Group }).__threeObj ?? []);
        const id = ray.intersectObjects(objects, true)[0]?.object.parent?.userData.nodeId as string | undefined;
        if (id) {
          if (!controlPointer.current) controlPointer.current = { pointerId: event.pointerId, pointerType: event.pointerType };
          if (event.button === 0 && allowDrag.current) gesture.current.begin(id, event.pointerId, event.clientX, event.clientY);
        }
      }
    }}
    onPointerUpCapture={event => {
      gesture.current.release(event.pointerId, event.clientX, event.clientY);
      if (pointer.current?.pointerId === event.pointerId) pointer.current = null;
      if (event.button !== 0) { gesture.current.cancel(); return; }
      // DragControls releases later on the canvas; that path consumes this same press.
      if (!positions.dragging) {
        const id = gesture.current.consume();
        if (id) chooseNode(id);
      }
    }}
    aria-label="3D 지식 지도. 빈 공간을 끌면 지도가 이동합니다. 묶음 별을 끌면 함께 이동하고 누르면 펼쳐 개별 별을 끌 수 있습니다. 스크롤로 확대·축소하고 미니맵 회전 버튼이나 보기 설정에서 느린 3D 회전을 켤 수 있습니다. 두 손가락으로 확대·이동할 수 있습니다. Tab과 Enter로 묶음을 펼칠 수 있으며 전체 항목은 목록 보기에서 탐색할 수 있습니다.">
    {ready && <ForceGraph3D<PositionedNode, RenderLink>
      ref={graph} width={size.width} height={size.height} graphData={data}
      backgroundColor="rgba(0,0,0,0)" controlType="orbit" showNavInfo={false}
      nodeLabel={() => ""} linkLabel={() => ""} nodeThreeObject={object}
      linkMaterial={link => {
        const from = String(endpoint(link.source)), to = String(endpoint(link.target)), key = JSON.stringify([from, to, link.kind, link.current]);
        let material = resources.lines.get(key);
        if (!material) { material = resources.retain(new LineBasicMaterial({ transparent: true, depthWrite: false, opacity: .65 })); resources.lines.set(key, material); }
        const focus = draggingId ?? selected;
        material.color.set(focus && from !== focus && to !== focus ? ui.border : link.current ? linkColor[link.kind] : ui.historical);
        return material;
      }}
      linkColor={link => {
        const focus = draggingId ?? selected;
        return focus && endpoint(link.source) !== focus && endpoint(link.target) !== focus ? ui.border : link.current ? linkColor[link.kind] : ui.historical;
      }}
      linkVisibility={link => {
        if (link.kind !== "subject" && link.kind !== "topic" && link.kind !== "area") return true;
        const from = String(endpoint(link.source)), to = String(endpoint(link.target));
        return [draggingId, selected, hoveredId.current].some(id => id === from || id === to);
      }}
      linkWidth={0}
      linkOpacity={.65} linkDirectionalArrowLength={link => link.kind === "evidence" || link.kind === "parent" || link.kind === "reference" ? 2 : 0} linkDirectionalArrowRelPos={.8}
      enableNodeDrag={!disabled}
      onNodeDrag={dragNode}
      onNodeDragEnd={node => {
        const summary = draggedSummary.current;
        const individual = summary ? null : dragged.current;
        draggedSummary.current = null;
        // An additional pointer may disable activation after a drag has already begun.
        const moved = positions.dragging ? positions.release(performance.now(), reduced) : false;
        const halo = summaryHalo.current;
        if (halo) {
          if (moved) {
            const now = performance.now();
            halo.releaseScale = summaryHaloScale(halo, halo.id, now, reduced);
            halo.releasedAt = now;
          } else summaryHalo.current = null;
        }
        frozenSpatial.current = null;
        const current = new Map(nodes.map(value => [value.id, value]));
        for (const rendered of data.nodes) fixPosition(rendered, current.get(rendered.id)!);
        if (!allowDrag.current) {
          // Native DragControls also pans/rotates on secondary buttons; undo its visual transform.
          const object = (node as PositionedNode & { __threeObj?: Group }).__threeObj;
          const original = current.get(node.id);
          if (object && original) { object.position.set(original.x, original.y, original.z); object.quaternion.identity(); }
        }
        graph.current?.d3ReheatSimulation();
        dragged.current = null; setDraggingId(null);
        if (moved) setMovedGroups(previous => {
          const next = new Map([...previous].filter(([, group]) => !individual || !group.members.includes(individual)));
          if (summary?.epoch === positions.groupEpoch) next.set(membershipKey(summary.id, summary.level), { representative: summary.id, members: summary.members, level: summary.level, epoch: summary.epoch });
          for (const [id, group] of spatialGroups) {
            const representative = current.get(id), target = positions.settlingTarget(id);
            const shifted = group.members.reduce((sum, member) => {
              const node = current.get(member)!;
              return { x: sum.x + node.x / group.members.length, y: sum.y + node.y / group.members.length, z: sum.z + node.z / group.members.length };
            }, { x: 0, y: 0, z: 0 });
            const willMove = target && representative && Math.hypot(target.x - representative.x, target.y - representative.y, target.z - representative.z) > .001;
            const hasMoved = Math.hypot(shifted.x - group.center.x, shifted.y - group.center.y, shifted.z - group.center.z) > .001;
            if (willMove || hasMoved) {
              next.set(membershipKey(id, spatialLevel), { representative: id, members: group.members, level: spatialLevel, epoch: positions.groupEpoch });
            }
          }
          return next;
        });
        if (moved || !allowDrag.current) gesture.current.cancel();
        const clicked = gesture.current.consume();
        if (clicked) chooseNode(clicked);
      }} enablePointerInteraction={!disabled}
      cooldownTicks={0} warmupTicks={0}
      // Canvas activation is owned by the press/release gesture, not delayed renderer hover.
      onNodeHover={node => {
        rendererHover.current = { id: node?.id ?? null, content: node ? collapsedCounts.has(node.id) ? { title: coreLabel(node, collapsedCounts.get(node.id)!, snapshot.view), detail: "끌어서 함께 이동하고, 눌러 펼칩니다." } : spatialCounts.has(node.id) ? { title: `근접 묶음 · ${spatialCounts.get(node.id)}개`, detail: "끌어서 함께 이동하고, 눌러 펼칩니다." } : { title: nodePresentation(node).title, detail: `${nodePresentation(node).subtitle ? `${nodePresentation(node).subtitle} · ` : ""}${kindName[node.kind]} · ${stateName(node)}` } : null };
        showRendererHover();
      }}
      onLinkHover={link => {
        rendererHover.current = { id: null, content: link ? { title: linkName[link.kind], detail: link.kind === "parent" ? "경로에서 계산 · 화살표는 상위 폴더 방향" : link.current ? "등록된 관계" : "과거 출처 근거 · 군집 계산에서 제외" } : null };
        showRendererHover();
      }}
    />}
    <div className={`graph-group-navigation${pinnedNames.size ? " with-keys" : ""}`} role="group" aria-label="지도의 묶음">
      {navigationGroups.map(node => {
        const title = groupTitle(node), count = title.match(/ · \d+개$/);
        return <button key={node.id} type="button" data-node-id={node.id}
        className={`graph-group-target${pinnedNames.has(node.id) ? " core-name" : ""}`} disabled={disabled}
        aria-label={`${title}, ${collapsedCounts.has(node.id) || spatialCounts.has(node.id) ? "눌러 펼치기" : "선택"}`}
        onFocus={event => { hoveredId.current = node.id; if (event.currentTarget.parentElement?.classList.contains("with-keys")) event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" }); }}
        onBlur={() => { if (hoveredId.current === node.id) hoveredId.current = null; }}
        onPointerEnter={event => { if (event.pointerType !== "touch" && pinnedNames.has(node.id)) hoveredId.current = node.id; }}
        onPointerLeave={event => { if (event.currentTarget !== document.activeElement && hoveredId.current === node.id) hoveredId.current = null; }}
        onClick={() => {
          const summary = collapsedCounts.has(node.id) || spatialCounts.has(node.id);
          chooseNode(node.id);
          if (summary) requestAnimationFrame(() => (spatialCounts.has(node.id) ? spatialCloseButton : coreCloseButton).current?.focus());
        }}>
        {pinnedNames.has(node.id) && <span className="group-key" aria-hidden="true">{[...pinnedNames].indexOf(node.id) + 1}</span>}
        <span className="group-name-copy"><span>{count ? title.slice(0, -count[0].length) : title}</span>
        {count && <span className="group-count">{pinnedNames.has(node.id) ? count[0].replace(/^ · /, "") : count[0]}</span>}</span>
      </button>; })}
    </div>
    <div className="graph-group-markers" ref={groupMarkerLayer} aria-hidden="true">
      {[...pinnedNames].map((id, index) => <span className="graph-group-marker group-key" key={id} data-node-id={id} hidden>{index + 1}</span>)}
    </div>
    <div className="node-labels" ref={labelLayer}
      onClick={event => { const label = (event.target as HTMLElement).closest<HTMLElement>(".node-label.interactive"); if (label?.dataset.nodeId) { chooseNode(label.dataset.nodeId); } }}>
      {Array.from({ length: MAX_VISIBLE_LABELS }, (_, index) => <div className="node-label" hidden key={index}><strong /><span /><small /><svg className="label-leader" aria-hidden="true" style={{ display: "none" }}><polyline /><circle r="1.5" /></svg></div>)}
    </div>
    {activeExpandedCore && (!selected || selectedPurposeCore) && !spatialReveal?.members.size && <div className="graph-core-actions">
      <div className="graph-core-heading">
        <button type="button" ref={coreCloseButton} onClick={event => { if (selectedPurposeCore && !onClearSelection()) return; if (event.detail === 0) container.current?.focus(); hoveredId.current = null; setHover(null); pendingReturn.current = coreReturn.current; restoringCoreReturn.current = coreReturn.current; coreReturn.current = null; setExpandedCore(null); }}>묶음 접기</button>
        <span className="graph-core-title">{(() => {
          const title = coreLabel(nodes.find(node => node.id === activeExpandedCore), cores.find(core => core.hub === activeExpandedCore)?.count ?? 0, snapshot.view);
          const count = title.match(/ · (\d+개)$/)!;
          return <><span>{title.slice(0, -count[0].length)}</span><span className="graph-core-separator" aria-hidden="true"> · </span><span className="graph-core-count">{count[1]}</span></>;
        })()}</span>
      </div>
      <div className="graph-core-navigation" role="group" aria-label="묶음 페이지">
        {disclosure?.hub === activeExpandedCore && <>
          <button type="button" disabled={disclosure.index === 0} onClick={() => setCorePage(disclosure.index - 1)}>이전</button>
          <span className="graph-core-page">{disclosure.index + 1}/{disclosure.pages}</span>
          <button type="button" disabled={disclosure.index + 1 === disclosure.pages} onClick={() => setCorePage(disclosure.index + 1)}>다음</button>
        </>}
        {(disclosure?.hub === activeExpandedCore || showAllCore && cores.some(core => core.hub === activeExpandedCore && core.count > 36)) &&
          <button type="button" onClick={() => setShowAllCore(value => !value)}>{showAllCore ? "나눠 보기" : "전체 보기"}</button>}
      </div>
    </div>}
    {spatialReveal && spatialReveal.members.size > 0 && !selected && <button type="button" ref={spatialCloseButton} className="graph-core-close" onClick={event => { if (event.detail === 0) container.current?.focus(); closeSpatialReveal(); }}>근접 묶음 {spatialReveal.members.size}개 접기</button>}
    <div className="graph-chrome">
    {ready && <MiniMap compact={compactChrome} nodes={currentDisplayNodes} getCamera={getCamera} onMove={panMiniMap} onZoom={zoomMiniMap} onFit={onFit} rotating={rotate} onToggleRotation={onToggleRotation}
      rotationUnavailable={reduced ? "움직임 줄이기 설정에서는 회전을 멈춥니다." : selected ? "자료 선택을 해제하면 회전할 수 있습니다." : undefined} disabled={disabled || positions.dragging} visible={visible} onResize={resizeMinimap} />}
    </div>
    {hover && (!selected || hoveredId.current !== selected) && <div className="graph-tooltip" data-node-id={hoveredId.current ?? undefined} role="status"><strong>{hover.title}</strong><span>{hover.detail}</span></div>}
    </div>
    <div className="graph-guidance"><GraphInstructions quick /></div>
  </div>;
}
