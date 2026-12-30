"use client";

import { useEffect, useRef, useState } from "react";
import { SpeechGestureDirector } from "../lib/gesture-director";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import {
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
} from "@pixiv/three-vrm-animation";

export const ANIMATIONS = [
  "Angry",
  "Blush",
  "Clapping",
  "Goodbye",
  "Greeting",
  "Jump",
  "LookAround",
  "ModelPose",
  "PeaceSign",
  "Relax",
  "Sad",
  "sample-mocopi",
  "Shoot",
  "ShowFullBody",
  "Sleepy",
  "Spin",
  "Squat",
  "Surprised",
  "test",
  "Thinking",
] as const;

export type AnimationName = (typeof ANIMATIONS)[number];

export type AnimationCommand = {
  name: AnimationName;
  id: number;
  loop?: boolean;
};

type AvatarProps = {
  animationCommand?: AnimationCommand | null;
  onAnimationDone?: () => void;
  desktopMode?: boolean;
};

/**
 * "Leaning in to listen" pose, layered on top of the animation mixer.
 * Euler angles in radians [x, y, z], applied in ZYX order
 * (x first, then y, then z) on VRM normalized bones (T-pose rest).
 *
 * Right hand cups her ear, left hand is held up near her chest like a
 * little paw. Tune live with the sliders in âš™ Settings.
 */
const LISTEN_POSE: Record<string, [number, number, number]> = {
  // lean toward the screen, torso keeps facing the camera
  spine: [0.08, 0.0, 0.0],
  chest: [0.06, 0.0, 0.0],
  upperChest: [0.04, 0.0, 0.0],

  // head / neck (tuned)
  neck: [0.05, -0.38, 0.03],
  head: [0.1, 0.67, 0.1],

  // right arm: hand cupped at the ear (tuned)
  rightShoulder: [0.0, 0.0, -0.08],
  rightUpperArm: [-2.29, 1.65, -0.48],
  rightLowerArm: [0.0, 2.55, 0.0],
  rightHand: [0.68, 0.0, 0.0],

  // right fingers softly curled
  rightIndexProximal: [0, 0, 0.3],
  rightIndexIntermediate: [0, 0, 0.4],
  rightIndexDistal: [0, 0, 0.25],
  rightMiddleProximal: [0, 0, 0.35],
  rightMiddleIntermediate: [0, 0, 0.45],
  rightMiddleDistal: [0, 0, 0.25],
  rightRingProximal: [0, 0, 0.4],
  rightRingIntermediate: [0, 0, 0.45],
  rightRingDistal: [0, 0, 0.25],
  rightLittleProximal: [0, 0, 0.45],
  rightLittleIntermediate: [0, 0, 0.45],
  rightLittleDistal: [0, 0, 0.25],

  // left arm: little paw held up near the chest
  leftShoulder: [0.0, 0.0, 0.04],
  leftUpperArm: [0.0, 0.0, -1.25],
  leftLowerArm: [0.0, -2.3, 0.0],
  leftHand: [0.0, 0.0, -0.1],

  // left fingers curled into a soft fist
  leftIndexProximal: [0, 0, -0.5],
  leftIndexIntermediate: [0, 0, -0.55],
  leftIndexDistal: [0, 0, -0.3],
  leftMiddleProximal: [0, 0, -0.55],
  leftMiddleIntermediate: [0, 0, -0.6],
  leftMiddleDistal: [0, 0, -0.3],
  leftRingProximal: [0, 0, -0.6],
  leftRingIntermediate: [0, 0, -0.6],
  leftRingDistal: [0, 0, -0.3],
  leftLittleProximal: [0, 0, -0.65],
  leftLittleIntermediate: [0, 0, -0.6],
  leftLittleDistal: [0, 0, -0.3],
};

/**
 * The longer she listens, the closer her face gets to the screen.
 *  distance: how far she steps toward the camera at full approach
 *  seconds:  how long it takes to get all the way there
 */
const APPROACH: Record<string, number> = { distance: 0.9, seconds: 5 };

/** Scales every extra bit of cuteness (0 = off, 1 = default, 1.5 = a lot). */
const EXPRESS: Record<string, number> = { amount: 1 };
// Serie idle variety upgrade: adjustable quiet time between autonomous clips.
const IDLE_TIMING: Record<string, number> = { gap: 1.35 };
// Serie smooth mouth: adjustable without editing code again.
const MOUTH_MOTION: Record<string, number> = { speed: 0.60, strength: 0.75 };

// Pose sliders shown in Settings (live tuning)
const TUNER_FIELDS: {
  label: string;
  bone: string;
  axis: 0 | 1 | 2;
  min: number;
  max: number;
}[] = [
  { label: "Head turn", bone: "head", axis: 1, min: -1.2, max: 1.2 },
  { label: "Neck turn", bone: "neck", axis: 1, min: -1, max: 1 },
  { label: "Arm twist", bone: "rightUpperArm", axis: 0, min: -3.14, max: 3.14 },
  { label: "Elbow forward", bone: "rightUpperArm", axis: 1, min: -0.5, max: 2 },
  { label: "Elbow raise", bone: "rightUpperArm", axis: 2, min: -1.6, max: 1 },
  { label: "Elbow bend", bone: "rightLowerArm", axis: 1, min: 0, max: 3 },
  { label: "Palm twist", bone: "rightHand", axis: 0, min: -2, max: 2 },
  { label: "Left arm lower", bone: "leftUpperArm", axis: 2, min: -1.6, max: 0 },
  { label: "Left elbow bend", bone: "leftLowerArm", axis: 1, min: -3, max: 0 },
];

// Behaviour sliders shown in Settings
const SETTINGS_FIELDS: {
  label: string;
  obj: Record<string, number>;
  key: string;
  min: number;
  max: number;
}[] = [
  { label: "Approach distance", obj: APPROACH, key: "distance", min: 0, max: 1.5 },
  { label: "Approach time (s)", obj: APPROACH, key: "seconds", min: 1, max: 15 },
  { label: "Expressiveness", obj: EXPRESS, key: "amount", min: 0, max: 1.5 },
  { label: "Idle gesture gap (s)", obj: IDLE_TIMING, key: "gap", min: 0.7, max: 12 },
  { label: "Mouth speed", obj: MOUTH_MOTION, key: "speed", min: 0.3, max: 1.3 },
  { label: "Mouth opening", obj: MOUTH_MOTION, key: "strength", min: 0.2, max: 1 },
];

const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, "ZYX");
const _q2 = new THREE.Quaternion();
const _e2 = new THREE.Euler(0, 0, 0, "XYZ");

type Offsets = Record<string, [number, number, number]>;

export default function Avatar({
  animationCommand,
  onAnimationDone,
  desktopMode = false,
}: AvatarProps) {
  const mountRef = useRef<HTMLDivElement>(null);

  const playRef = useRef<
    ((name: AnimationName, loop?: boolean, force?: boolean) => void) | null
  >(null);

  const doneRef = useRef(onAnimationDone);
  const commandIdRef = useRef<number | null>(null);
  const listeningRef = useRef(false);

  const [status, setStatus] = useState("Loading avatar...");
  const [clipReport, setClipReport] = useState<Partial<Record<AnimationName, {
    state: "ready" | "failed"; duration?: number; tracks?: number;
  }>>>({});
  const [selectedAnimation, setSelectedAnimation] =
    useState<AnimationName>("Thinking");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    doneRef.current = onAnimationDone;
  }, [onAnimationDone]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let disposed = false;
    let frameId = 0;
    let vrm: any = null;

    // Lip-sync: one shared AudioContext + analyser, one source per audio element.
    let speechAudio: HTMLAudioElement | null = null;
    let speechContext: AudioContext | null = null;
    let speechAnalyser: AnalyserNode | null = null;
    let liveAnalyser: AnalyserNode | null = null;
    let speechSource: MediaElementAudioSourceNode | null = null;

    const speechData = new Float32Array(2048);
    let mouthOpen = 0;
    let isSpeaking = false;

    // Smoothed weights
    let listenWeight = 0;
    let speakWeight = 0;
    let closeness = 0; // 0..1, grows the longer she listens

    // Speaking gestures
    let nextSpeakGesture = 0;
    let lastSpeakGesture: AnimationName | null = null;
    // Serie expressive director: one selector for each conversational reaction.
    const gestureDirector = new SpeechGestureDirector();
    let phraseReady = false;
    // Speaking reaction upgrade: use the existing response mood and audio envelope.
    let speakingMood = "neutral";
    let speechEmphasis = 0;
    let nextBeat = 0;
    let beatStart = -10;
    let beatSide = 1;
    let faceHappy = 0, faceSad = 0, faceAngry = 0;
    let faceSurprised = 0, faceRelaxed = 0, faceBlush = 0;

    // Cute listening behaviours
    let listenStartedAt = -10;
    let nextNod = 2;
    let nodStart = -10;
    let nextGlance = 3;
    let glanceUntil = 0;
    const glanceTarget = new THREE.Vector3();
    const glanceOffset = new THREE.Vector3();

    // Pose layer bookkeeping (see applyLayers)
    const baseQs = new Map<string, THREE.Quaternion>();
    const outQs = new Map<string, THREE.Quaternion>();

    let mixer: THREE.AnimationMixer | null = null;
    let currentAction: THREE.AnimationAction | null = null;

    const clips = new Map<string, THREE.AnimationClip>();
    const scene = new THREE.Scene();
    scene.background = desktopMode ? null : new THREE.Color("#171827");

    const camera = new THREE.PerspectiveCamera(
      22,
      mount.clientWidth / Math.max(mount.clientHeight, 1),
      0.1,
      100
    );

    // Serie desktop portrait v1
    let desktopPortrait: { center: THREE.Vector3; height: number } | null = null;
    const frameDesktopPortrait = () => {
      if (!desktopPortrait) return;
      const { center, height } = desktopPortrait;
      const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const frameHeight = Math.max(height * 0.64, height * 0.46 / Math.max(0.3, camera.aspect));
      const distance = frameHeight / (2 * tan);
      camera.position.set(center.x, center.y, center.z + distance);
      camera.lookAt(center);
    };

    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: desktopMode,
      powerPreference: "low-power",
    });

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    if (desktopMode) renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";

    mount.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xdce5ff, 0x494052, 1.1));

    const keyLight = new THREE.DirectionalLight(0xffeee5, 1.35);
    keyLight.position.set(1, 2, 4);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x9dbaff, 0.45);
    fillLight.position.set(-3, 1, 2);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffc9e8, 0.6);
    rimLight.position.set(0, 2, -3);
    scene.add(rimLight);

    // Where her eyes look: near the camera, with a little life added.
    const lookTarget = new THREE.Object3D();
    scene.add(lookTarget);

    let elapsed = 0;
    let currentAnimation: AnimationName | null = null;
    let baseModelY = 0;
    let baseModelZ = 0;
    let baseModelRotationY = 0;
    let currentIsLooping = false;
    let authoredTracks = new Set<string>();
    let animationsReady = false;

    // Autonomous idle animation cycle.
    // Remain in ModelPose between short, occasional one-shot gestures.
    let startupGreetingPlayed = false;
    let greetingLoadSettled = false;
    let nextIdleGesture = 0;
    let idleGestureIndex = 0;
    // Every clip in this list gets its turn, rather than random repeats.
    // Keep angry, sad and goodbye for genuinely appropriate conversation.
    const idleGestures: AnimationName[] = [
      "Blush", "Spin", "PeaceSign", "LookAround", "Relax",
      "ShowFullBody", "Sleepy", "Jump", "Thinking",
    ];
    // Serie animation director v3: separate autonomous modes from commands.
    let thinkingActive = false;
    let thinkingIndex = 0;
    let nextThinkingGesture = 0;
    const thinkingGestures: AnimationName[] = ["Thinking", "LookAround", "Relax", "Thinking", "ModelPose"];
    let autoMode: "idle" | "think" | "speech" | "tail" | null = null;
    let autoUntil = 0;
    const canAutoPlay = (name: AnimationName) => {
      const clip = clips.get(name);
      return !!clip && (name === "ModelPose" || clip.duration > 0.15);
    };
    const scheduleIdleGesture = () => {
      // Wall-clock scheduling: a slow render frame should not extend the rest.
      nextIdleGesture = performance.now() + (IDLE_TIMING.gap + Math.random() * 0.65) * 1000;
    };

    const playAnimation = (
      name: AnimationName,
      loop = name === "Relax",
      force = false
    ) => {
      if (!mixer) return;

      const clip = clips.get(name);

      if (!clip) {
        console.warn(`Animation not loaded yet: ${name}`);
        return;
      }

      if (
        !force && name === currentAnimation &&
        currentAction?.isRunning() &&
        loop === currentIsLooping
      ) {
        return;
      }

      autoMode = null;
      autoUntil = 0;
      const previous = currentAction;
      const next = mixer.clipAction(clip);

      next.reset();
      next.enabled = true;
      next.setEffectiveWeight(1);
      next.setEffectiveTimeScale(1);
      next.setLoop(
        loop ? THREE.LoopRepeat : THREE.LoopOnce,
        loop ? Infinity : 1
      );
      next.clampWhenFinished = !loop;
      next.play();

      // A slightly longer blend avoids sharp pose changes at speech boundaries.
      if (previous && previous !== next) {
        previous.crossFadeTo(next, 0.5, false);
      } else if (!previous) {
        next.fadeIn(0.5);
      }

      currentAction = next;
      currentAnimation = name;
      currentIsLooping = loop;
      authoredTracks = new Set(clip.tracks.map(track => track.name));
      console.info("Serie animation:", name, loop ? "loop" : "one-shot",
        clip.duration.toFixed(2) + "s", clip.tracks.length + " tracks");

      setSelectedAnimation(name);
    };

    playRef.current = playAnimation;

    // Serie natural gesture completion.
    // Non-looping gestures finish at their authored length. The deadline is
    // only a watchdog on animation time, not a wall-clock interruption.
    const playAutomatic = (name: AnimationName, mode: "idle" | "think" | "speech") => {
      if (!canAutoPlay(name)) return 0;
      const duration = clips.get(name)!.duration;
      const loop = name === "ModelPose";
      const budget = loop ? 3000 : Math.max(900, duration * 1000 + 500);
      playAnimation(name, loop, !loop);
      autoMode = mode;
      autoUntil = elapsed + budget / 1000;
      return budget;
    };
    const chooseThinkingGesture = () => {
      for (let i = 0; i < thinkingGestures.length; i++) {
        const candidate = thinkingGestures[thinkingIndex++ % thinkingGestures.length];
        if (!canAutoPlay(candidate)) continue;
        const budget = playAutomatic(candidate, "think");
        nextThinkingGesture = performance.now() + budget + 140;
        return;
      }
      nextThinkingGesture = performance.now() + 500;
    };

    // After a one-shot animation ends, go back to the calm idle pose.
    const returnToIdle = () => {
      autoMode = null;
      autoUntil = 0;
      // Do not restart the same running base pose just because a timer ended.
      playAnimation("ModelPose", true);
      scheduleIdleGesture();
    };

    const onAnimationFinished = (
      event: { action: THREE.AnimationAction }
    ) => {
      if (disposed || event.action !== currentAction) return;
      if (currentIsLooping) return;

      const wasCommanded = commandIdRef.current !== null;
      const previousMode = autoMode;
      returnToIdle();
      if (previousMode === "think") nextThinkingGesture = performance.now() + 180;
      if (previousMode === "speech") nextSpeakGesture = performance.now() + 180;

      if (wasCommanded) {
        commandIdRef.current = null;
        doneRef.current?.();
      }
    };

    /**
     * Applies the listening pose and all the small "alive" offsets on top of
     * the animation mixer.
     *
     * Bones the mixer doesn't rewrite every frame (static tracks) would
     * otherwise keep our last result, so for every bone we touch we remember
     * (a) the clip value underneath (base) and (b) what we wrote (out).
     * If the bone still equals what we wrote, the mixer did not touch it, so
     * we restore the saved base first. That makes fade-in/out exact.
     */
    const applyLayers = (extra: Offsets, approach: number) => {
      const names = new Set<string>(outQs.keys());
      if (listenWeight > 0) {
        for (const n of Object.keys(LISTEN_POSE)) names.add(n);
      }
      for (const n of Object.keys(extra)) names.add(n);

      for (const name of names) {
        const bone = vrm.humanoid.getNormalizedBoneNode(name as any);

        if (!bone) {
          outQs.delete(name);
          baseQs.delete(name);
          continue;
        }

        let base = baseQs.get(name);
        const out = outQs.get(name);

        if (out && base && bone.quaternion.equals(out)) {
          bone.quaternion.copy(base);
        }

        if (!base) {
          base = new THREE.Quaternion();
          baseQs.set(name, base);
        }
        base.copy(bone.quaternion);

        const pose = listenWeight > 0 ? LISTEN_POSE[name] : undefined;
        const add = extra[name];

        if (!pose && !add) {
          // Nothing to apply any more: bone already holds its base value.
          outQs.delete(name);
          baseQs.delete(name);
          continue;
        }

        if (pose) {
          // Lean in a bit more as she gets closer.
          let pitch = pose[0];
          if (name === "spine" || name === "chest") pitch += 0.06 * approach;
          else if (name === "head") pitch += 0.08 * approach;

          _q.setFromEuler(_e.set(pitch, pose[1], pose[2], "ZYX"));
          bone.quaternion.slerp(_q, listenWeight);
        }

        if (add) {
          _q2.setFromEuler(_e2.set(add[0], add[1], add[2], "XYZ"));
          bone.quaternion.multiply(_q2);
        }

        let o = outQs.get(name);
        if (!o) {
          o = new THREE.Quaternion();
          outQs.set(name, o);
        }
        o.copy(bone.quaternion);
      }
    };

    const modelLoader = new GLTFLoader();
    modelLoader.register((parser) => new VRMLoaderPlugin(parser));

    modelLoader.load(
      "/models/assistant.vrm",
      (gltf) => {
        if (disposed) {
          VRMUtils.deepDispose(gltf.scene);
          return;
        }

        vrm = gltf.userData.vrm;

        if (!vrm) {
          setStatus("Could not load avatar");
          return;
        }

        console.log(
          "Avatar expressions:",
          vrm.expressionManager?.expressions.map(
            (item: any) => item.expressionName
          )
        );

        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        VRMUtils.removeUnnecessaryJoints(gltf.scene);
        scene.add(vrm.scene);

        const bounds = new THREE.Box3().setFromObject(vrm.scene);
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());

        const headBone = vrm.humanoid.getNormalizedBoneNode("head");
        const head = new THREE.Vector3();

        if (headBone) {
          headBone.getWorldPosition(head);
        } else {
          head.set(center.x, bounds.max.y - size.y * 0.12, center.z);
        }

        // Preserve the camera framing you liked.
        const target = new THREE.Vector3(
          center.x,
          head.y - size.y * 0.08,
          center.z
        );

        camera.position.set(
          center.x,
          target.y + size.y * 0.025,
          center.z + 2.5
        );

        if (desktopMode) {
          desktopPortrait = {
            center: new THREE.Vector3(center.x, bounds.min.y + size.y * 0.78, center.z),
            height: Math.max(0.01, size.y),
          };
          frameDesktopPortrait();
        } else {
          camera.lookAt(target);
        }
        camera.updateProjectionMatrix();

        baseModelY = vrm.scene.position.y;
        baseModelZ = vrm.scene.position.z;
        baseModelRotationY = vrm.scene.rotation.y;

        mixer = new THREE.AnimationMixer(vrm.scene);
        mixer.addEventListener("finished", onAnimationFinished);

        const animationLoader = new GLTFLoader();
        animationLoader.register(
          (parser) => new VRMAnimationLoaderPlugin(parser)
        );

        let loadedCount = 0;

        const loadClip = (name: AnimationName, attempt = 0): Promise<void> =>
          new Promise((resolve) => {
            animationLoader.load(
              `/animations/${name}.vrma`,
              (animationGltf) => {
                if (disposed || !vrm || !mixer) return resolve();

                const animations = animationGltf.userData.vrmAnimations;

                if (!animations?.length) {
                  console.warn(`No VRM animation found: ${name}`);
                  setClipReport(prev => ({ ...prev, [name]: { state: "failed" } }));
                  return resolve();
                }

                // A malformed retargeted clip must not strand a loader worker.
                let clip: THREE.AnimationClip;
                try {
                  clip = createVRMAnimationClip(animations[0], vrm);
                  if (!clip.tracks.length || !Number.isFinite(clip.duration)) {
                    throw new Error("No usable animation tracks");
                  }
                } catch (error) {
                  console.error(`Could not retarget ${name}.vrma:`, error);
                  setClipReport(prev => ({ ...prev, [name]: { state: "failed" } }));
                  return resolve();
                }
                clips.set(name, clip);
                setClipReport(prev => ({ ...prev, [name]: {
                  state: "ready", duration: clip.duration, tracks: clip.tracks.length,
                } }));
                loadedCount++;
                setStatus(
                  `${loadedCount}/${ANIMATIONS.length} animations loaded`
                );

                // Start a valid pose as soon as the idle clip is ready.
                if (
                  !animationsReady &&
                  (name === "ModelPose" || name === "Relax")
                ) {
                  animationsReady = true;
                  playAnimation(
                    clips.has("ModelPose") ? "ModelPose" : name,
                    true
                  );
                }

                resolve();
              },
              undefined,
              (error) => {
                // Retry transient network failures (dev server restarting, etc.)
                if (!disposed && attempt < 2) {
                  setTimeout(
                    () => void loadClip(name, attempt + 1).then(resolve),
                    600 * (attempt + 1)
                  );
                  return;
                }
                if (!disposed) {
                  console.error(`Could not load ${name}.vrma:`, error);
                  setClipReport(prev => ({ ...prev, [name]: { state: "failed" } }));
                }
                resolve();
              }
            );
          });

        // Load the idle pose and opening greeting before the remaining clips.
        void (async () => {
          await loadClip("ModelPose");
          if (disposed) return;
          await loadClip("Greeting");
          greetingLoadSettled = true;

          const rest = ANIMATIONS.filter((n) => n !== "ModelPose" && n !== "Greeting");
          let nextIndex = 0;

          const worker = async () => {
            while (!disposed && nextIndex < rest.length) {
              await loadClip(rest[nextIndex++]);
            }
          };

          await Promise.all([worker(), worker(), worker(), worker()]);
          if (!disposed) {
            setStatus(`${clips.size}/${ANIMATIONS.length} animations ready`);
            console.table(ANIMATIONS.map(name => ({
              animation: name,
              status: clips.has(name) ? "ready" : "failed",
              duration: clips.get(name)?.duration ?? null,
              tracks: clips.get(name)?.tracks.length ?? null,
            })));
          }
        })();
      },
      undefined,
      (error) => {
        console.error("Failed to load assistant.vrm:", error);
        setStatus("Could not load avatar");
      }
    );

    const clock = new THREE.Clock();

    let nextBlink = 2.5 + Math.random() * 2.5;
    let blinkStart = -1;
    const blinkDuration = 0.16;

    // ---- Events from the page -------------------------------------------

    // Mic opened / message sent: hold the listening pose until she speaks.
    const handleListenStart = () => {
      // Only a new listening state should change the pose. Unconfirmed
      // microphone activity must not interrupt a requested action or speech.
      if (listeningRef.current || isSpeaking || commandIdRef.current !== null) return;
      thinkingActive = false;
      if (listenWeight < 0.3) {
        listenStartedAt = elapsed;
        nextNod = elapsed + 1.8;
        nextGlance = elapsed + 3;
      }
      listeningRef.current = true;
      commandIdRef.current = null;
      playAnimation("ModelPose", true); // steady base under the pose
    };

    const handleListenStop = () => {
      // A hands-free recognition session can end in silence repeatedly.
      // Only reset the idle timer if she was actually leaning in.
      if (listeningRef.current) scheduleIdleGesture();
      listeningRef.current = false;
    };

    const ensureSpeechContext = () => {
      if (!speechContext) {
        speechContext = new AudioContext();
        speechAnalyser = speechContext.createAnalyser();
        speechAnalyser.fftSize = 2048;
        speechAnalyser.connect(speechContext.destination);
      }
      return speechContext;
    };
    const handleAudioUnlock = () => {
      try { void ensureSpeechContext().resume().catch(() => {}); }
      catch { /* unsupported or temporarily blocked */ }
    };

    const handleThinkingStart = () => {
      thinkingActive = true;
      thinkingIndex = 0;
      listeningRef.current = false;
      commandIdRef.current = null;
      chooseThinkingGesture();
    };

    // Her voice starts: drop the listening pose, drive the mouth.
    const handleSpeechStart = async (event: Event) => {
      const audio = (event as CustomEvent<{ audio: HTMLAudioElement }>)
        .detail?.audio;
      if (!audio) return;

      liveAnalyser = null;
      const wasSpeaking = isSpeaking;
      thinkingActive = false;
      isSpeaking = true;
      listeningRef.current = false;
      commandIdRef.current = null;

      if (!wasSpeaking) {
        gestureDirector.beginReply();
        phraseReady = false;
        nextSpeakGesture = performance.now();
        speakingMood = "neutral";
        nextBeat = elapsed;
        playAnimation("ModelPose", true); // calm base while she talks
      }

      try {
        const context = ensureSpeechContext();
        if (speechAudio !== audio) {
          speechSource?.disconnect();
          speechAudio = audio;
          speechSource = context.createMediaElementSource(audio);
          speechSource.connect(speechAnalyser!);
        }

        await context.resume();
      } catch (error) {
        console.error("Avatar lip-sync initialization failed:", error);
      }
    };

    const handleLiveAudio = (event: Event) => {
      const analyser = (event as CustomEvent<{ analyser: AnalyserNode }>).detail?.analyser;
      if (!analyser) return;
      liveAnalyser = analyser;
      thinkingActive = false;
      isSpeaking = true;
      listeningRef.current = false;
      commandIdRef.current = null;
      gestureDirector.beginReply();
      phraseReady = false;
      nextSpeakGesture = performance.now();
      speakingMood = "neutral";
      nextBeat = elapsed;
      playAnimation("ModelPose", true);
    };

    const handleSpeakingPhrase = (event: Event) => {
      const detail = (event as CustomEvent<{ mood?: string; text?: string }>).detail;
      const result = gestureDirector.observe(detail?.mood ?? "neutral", detail?.text ?? "");
      speakingMood = result.tone;
      phraseReady = true;
      if (result.initial) nextSpeakGesture = performance.now();
      nextBeat = Math.min(nextBeat, elapsed + 0.1);
    };

    // Speech finished / cancelled / failed: calm idle.
    const handleSpeechStop = (event: Event) => {
      thinkingActive = false;
      // Only a normal reply completion may finish its reaction. Spoken Stop,
      // typed interruptions, a new command and errors still cancel instantly.
      const finished = (event as CustomEvent<{ finished?: boolean }>).detail?.finished === true;
      const finishReaction = finished && isSpeaking && autoMode === "speech" &&
        !currentIsLooping && !!currentAction?.isRunning();
      phraseReady = false;
      liveAnalyser = null;
      isSpeaking = false;
      listeningRef.current = false;
      commandIdRef.current = null;
      mouthOpen = 0;
      speakingMood = "neutral";
      speechEmphasis = 0;
      beatStart = -10;

      const expressions = vrm?.expressionManager;
      expressions?.setValue("aa", 0);
      expressions?.setValue("ih", 0);
      expressions?.setValue("ou", 0);
      expressions?.setValue("ee", 0);
      expressions?.setValue("oh", 0);

      if (finishReaction) {
        autoMode = "tail";
        // Keep the current talking gesture until its natural end.
        // A confirmed new command or explicit Stop can still interrupt it.
      } else {
        autoMode = null;
        autoUntil = 0;
        playAnimation("ModelPose", true);
      }
      scheduleIdleGesture();
    };

    window.addEventListener("anime-assistant-thinking-start", handleThinkingStart);
    window.addEventListener("anime-assistant-audio-unlock", handleAudioUnlock);
    window.addEventListener("anime-assistant-listen-start", handleListenStart);
    window.addEventListener("anime-assistant-listen-stop", handleListenStop);
    window.addEventListener(
      "anime-assistant-audio-start",
      handleSpeechStart
    );
    window.addEventListener("serie-live-audio", handleLiveAudio);
    window.addEventListener("anime-assistant-speaking-phrase", handleSpeakingPhrase);
    window.addEventListener("anime-assistant-stop", handleSpeechStop);

    // ---- Render loop -----------------------------------------------------

    let lastFrameTime = 0;

const render = () => {
  frameId = requestAnimationFrame(render);

  const now = performance.now();

  if (now - lastFrameTime < 1000 / 30 - 1) return;

  lastFrameTime = now;

      const delta = Math.min(clock.getDelta(), 0.05);
      elapsed += delta;
      const t = elapsed;

      mixer?.update(delta);

      // Use the same elapsed animation time as mixer.update(delta).
      // A slow rendering frame must not cause a gesture to be cut mid-motion.
      if (autoMode && elapsed >= autoUntil) {
        const expired = autoMode;
        returnToIdle();
        if (expired === "think") nextThinkingGesture = now + 140;
        if (expired === "speech") nextSpeakGesture = now + 180;
      }
      if (thinkingActive && !listeningRef.current && !isSpeaking &&
          animationsReady && !autoMode && now >= nextThinkingGesture) {
        chooseThinkingGesture();
      }

      // One startup greeting per mounted avatar, then autonomous idle gestures.
      // Never interrupt listening, speech, thinking, or a commanded action.
      if (
        !listeningRef.current &&
        !isSpeaking && !thinkingActive && !autoMode &&
        animationsReady &&
        currentAnimation === "ModelPose" &&
        currentIsLooping &&
        greetingLoadSettled
      ) {
        if (!startupGreetingPlayed) {
          startupGreetingPlayed = true;
          scheduleIdleGesture();
          if (clips.has("Greeting")) {
            commandIdRef.current = null;
            playAutomatic("Greeting", "idle");
          }
        } else if (performance.now() >= nextIdleGesture) {
          let picked: AnimationName | null = null;
          for (let i = 0; i < idleGestures.length; i++) {
            const candidate = idleGestures[idleGestureIndex % idleGestures.length];
            idleGestureIndex += 1;
            if (canAutoPlay(candidate)) {
              picked = candidate;
              break;
            }
          }
          scheduleIdleGesture();
          if (picked) {
            commandIdRef.current = null;
            playAutomatic(picked, "idle");
          }
        }
      }

      const speechPlaying = isSpeaking && (!!liveAnalyser || (!!speechAudio &&
        !speechAudio.paused && !speechAudio.ended));
      // Choose an immediate reaction for the first phrase, then new gestures
      // only when the previous action has finished and sound is playing.
      if (
        speechPlaying && phraseReady && !listeningRef.current && animationsReady &&
        currentAnimation === "ModelPose" && currentIsLooping &&
        commandIdRef.current === null && !autoMode && now >= nextSpeakGesture
      ) {
        const pick = gestureDirector.next(canAutoPlay);
        if (pick && pick !== "ModelPose") {
          lastSpeakGesture = pick;
          const budget = playAutomatic(pick, "speech");
          nextSpeakGesture = now + budget + 180;
          console.info("Serie speaking gesture:", speakingMood, pick);
        } else {
          lastSpeakGesture = null;
          nextSpeakGesture = now + 550;
        }
      }

      // ---- Smoothed weights ----
      const targetW = listeningRef.current ? 1 : 0;
      listenWeight += (targetW - listenWeight) * Math.min(1, delta * 8);
      if (targetW === 0 && listenWeight < 0.002) listenWeight = 0;

      speakWeight += ((speechPlaying ? 1 : 0) - speakWeight) * Math.min(1, delta * 5);
      if (!isSpeaking && speakWeight < 0.002) speakWeight = 0;

      // The longer she listens, the closer she gets to the screen.
      if (listeningRef.current) {
        closeness = Math.min(
          1,
          closeness + delta / Math.max(0.5, APPROACH.seconds)
        );
      } else {
        closeness = Math.max(0, closeness - delta * 3);
      }
      const approach = 1 - (1 - closeness) * (1 - closeness); // ease-out

      const amount = EXPRESS.amount;
      const L = listenWeight;
      const S = speakWeight;

      // ---- Cute listening events ----
      // "mm-hm" nods every few seconds
      if (listeningRef.current && elapsed >= nextNod) {
        nodStart = elapsed;
        nextNod = elapsed + 2.2 + Math.random() * 2.2;
      }
      const nodPhase = (elapsed - nodStart) / 0.55;
      const nod =
        nodPhase >= 0 && nodPhase <= 1
          ? Math.abs(Math.sin(nodPhase * Math.PI * 2))
          : 0;

      // wide-eyed "perk up" right when she starts listening
      const perk = listeningRef.current
        ? Math.exp(-(elapsed - listenStartedAt) * 2.5)
        : 0;

      // shy little glances away, then back
      if ((L > 0.5 || S > 0.5) && elapsed >= nextGlance) {
        const side = Math.random() < 0.5 ? -1 : 1;
        glanceTarget.set(side * 0.35 * amount, -0.12 * amount, 0);
        glanceUntil = elapsed + 0.7;
        nextGlance = elapsed + 3.5 + Math.random() * 3;
      }
      if (elapsed > glanceUntil) glanceTarget.set(0, 0, 0);
      glanceOffset.lerp(glanceTarget, Math.min(1, delta * 8));

      lookTarget.position.set(
        camera.position.x + glanceOffset.x + Math.sin(t * 1.3) * 0.04 * amount,
        camera.position.y + glanceOffset.y + Math.sin(t * 0.9 + 1) * 0.03 * amount,
        camera.position.z
      );

      // ---- Extra bone offsets layered on top ----
      const extra: Offsets = {};
      const add = (name: string, x: number, y: number, z: number) => {
        const e = extra[name] ?? (extra[name] = [0, 0, 0]);
        e[0] += x;
        e[1] += y;
        e[2] += z;
      };

      // always: tiny idle sway so she never looks frozen
      const idleAmt = 0.6 * amount * (1 - L);
      add("head", 0, Math.sin(t * 0.45) * 0.03 * idleAmt, Math.sin(t * 0.6) * 0.03 * idleAmt);
      if (currentAnimation === "ModelPose" && !isSpeaking && L < 0.05) {
        const breathe = Math.sin(t * 1.8) * 0.012 * amount;
        add("chest", breathe, 0, Math.sin(t * 0.8) * 0.025 * amount);
        add("head", Math.sin(t * 1.2) * 0.035 * amount,
          Math.sin(t * 0.7) * 0.055 * amount, Math.sin(t * 0.9) * 0.04 * amount);
      }

      if (L > 0.01) {
        const w = L * amount;
        // curious head tilt + sway
        add("head", 0, Math.sin(t * 0.9) * 0.05 * w, Math.sin(t * 1.3) * 0.06 * w);
        // nods and the surprised "perk up"
        add("head", nod * 0.1 * w - perk * 0.06 * w, 0, 0);
        add("spine", nod * 0.02 * w, 0, Math.sin(t * 0.8) * 0.03 * w);
        add("chest", Math.sin(t * 2) * 0.01 * w * (0.5 + approach), 0, 0);
        // right hand flutters against her ear, trying to hear better
        add("rightHand", 0, 0, Math.sin(t * 2.6) * 0.1 * w);
        add("rightLowerArm", 0, Math.sin(t * 1.7) * 0.05 * w, 0);
        // left paw wiggles a bit
        add("leftHand", 0, 0, Math.sin(t * 3.1 + 1) * 0.08 * w);
        add("leftLowerArm", 0, Math.sin(t * 2.2) * 0.04 * w, 0);
      }

      if (S > 0.01) {
        const w = S * amount;
        // Accent gestures follow the actual audio rather than a fixed loop.
        speechEmphasis += (mouthOpen - speechEmphasis) * Math.min(1, delta * 9);
        if (speechPlaying && speechEmphasis > 0.11 && elapsed >= nextBeat) {
          beatStart = elapsed;
          beatSide *= -1;
          nextBeat = elapsed + 0.54 + Math.random() * 0.48;
        }
        const phase = (elapsed - beatStart) / 0.48;
        const beat = phase >= 0 && phase <= 1 ? Math.sin(phase * Math.PI) : 0;
        const subdued = ["sad", "sleepy", "relaxed"].includes(speakingMood);
        const lively = ["happy", "excited", "playful", "surprised"].includes(speakingMood);
        const strength = subdued ? 0.45 : lively ? 1.25 : 0.85;
        const accent = beat * w * strength;
        add("head", 0.11 * accent, 0, 0.045 * beatSide * accent);
        add("chest", 0.045 * accent, 0, 0.02 * beatSide * accent);
        // Keep full-body VRMA choreography intact; gesture with hands only
        // from the calm base pose.
        if (currentAnimation === "ModelPose") {
          const side = beatSide > 0 ? "right" : "left";
          const sign = beatSide > 0 ? 1 : -1;
          add(side + "UpperArm", -0.19 * accent, 0, -sign * 0.12 * accent);
          add(side + "LowerArm", 0, sign * 0.24 * accent, 0);
          add(side + "Hand", 0.09 * accent, 0, sign * 0.12 * accent);
        }
        // expressive talking: head bobs with her voice, sways, tilts
        add(
          "head",
          Math.sin(t * 2.4) * 0.025 * w + mouthOpen * 0.05 * w,
          Math.sin(t * 0.8) * 0.07 * w,
          Math.sin(t * 1.1) * 0.06 * w
        );
        add("neck", 0, Math.sin(t * 0.7 + 0.5) * 0.04 * w, 0);
        add("spine", 0, Math.sin(t * 0.7) * 0.03 * w, Math.sin(t * 0.9) * 0.02 * w);
        add("chest", Math.sin(t * 1.6) * 0.01 * w, 0, 0);
      }

      if (vrm) {
        applyLayers(extra, approach);

        // eyes keep looking at the screen (with wobble + shy glances)
        if (vrm.lookAt) {
          vrm.lookAt.target = L > 0.5 || S > 0.5 ? lookTarget : null;
        }

        const em = vrm.expressionManager;

        if (em) {
          const setExp = (name: string, value: number, safe = false) => {
            const ex = em.getExpression(name);
            if (!ex) return;

            const expressionTrack = safe ? em.getExpressionTrackName(name) : null;
            if (safe && !isSpeaking && !listeningRef.current && !currentIsLooping &&
                expressionTrack && authoredTracks.has(expressionTrack)) {
              return; // the mixer already supplied the authored face expression
            }
            let v = Math.min(1, Math.max(0, value));

            // Some models' "happy" blocks the mouth or blink while active;
            // never let that kill lip-sync or blinking.
            if (safe) {
              if (ex.overrideMouth === "block" && (isSpeaking || mouthOpen > 0.01)) {
                v = 0;
              }
              if (ex.overrideMouth === "blend" && isSpeaking) v *= 0.55;
              if (ex.overrideBlink === "block" && blinkStart >= 0) v = 0;
            }

            em.setValue(name, v);
          };

          // ---- Lip-sync ----
          const playing = isSpeaking && (!!liveAnalyser || (!!speechAudio &&
            !speechAudio.paused && !speechAudio.ended &&
            !speechAudio.seeking && speechAudio.readyState >= 2));
          const activeAnalyser = liveAnalyser ?? speechAnalyser;
          let target = 0;
          if (playing && activeAnalyser) {
            // A wider audio window suppresses tiny waveform fluctuations.
            activeAnalyser.getFloatTimeDomainData(speechData);
            let sum = 0;
            for (let i = 0; i < speechData.length; i++) {
              sum += speechData[i] * speechData[i];
            }
            const rms = Math.sqrt(sum / speechData.length);
            target = Math.min(1, Math.max(0, (rms - 0.008) * 12));
          }

          // Smooth independently of frame rate. The slower release joins
          // nearby syllables instead of flickering open/shut at every peak.
          const response = (target > mouthOpen ? 25 : 18) * MOUTH_MOTION.speed;
          mouthOpen += (target - mouthOpen) * (1 - Math.exp(-delta * response));
          if (mouthOpen < 0.01 || !playing) mouthOpen = 0;

          // No time-driven vowel cycling: avoid random-looking mouth shapes.
          setExp("aa", mouthOpen * MOUTH_MOTION.strength);
          setExp("ih", 0);
          setExp("ou", 0);
          setExp("ee", 0);
          setExp("oh", 0);

          // ---- Feelings ----
          const idle = (1 - L) * (1 - S);

          // Ease facial moods in/out instead of snapping between expressions.
          const mood = speakingMood;
          const positive = ["happy", "greeting", "goodbye", "excited", "playful", "peace", "clap", "wave"].includes(mood);
          const alpha = Math.min(1, delta * 5);
          faceHappy += ((positive ? 0.65 : mood === "shy" ? 0.34 : mood === "neutral" ? 0.15 : 0) * S - faceHappy) * alpha;
          faceSad += ((mood === "sad" ? 0.65 : 0) * S - faceSad) * alpha;
          faceAngry += ((mood === "angry" ? 0.65 : 0) * S - faceAngry) * alpha;
          faceSurprised += ((mood === "surprised" ? 0.62 : mood === "excited" ? 0.18 : 0) * S - faceSurprised) * alpha;
          faceRelaxed += ((mood === "relaxed" || mood === "sleepy" ? 0.5 : 0) * S - faceRelaxed) * alpha;
          faceBlush += ((mood === "shy" ? 0.75 : positive ? 0.22 : 0) * S - faceBlush) * alpha;

          // soft smile: faint at idle, bigger when listening closely / talking
          setExp(
            "happy",
            ((0.08 + 0.045 * (1 + Math.sin(t * 0.8))) * idle + faceHappy + (0.1 + 0.2 * approach) * L) * amount,
            true
          );
          setExp("relaxed", (0.2 * L + faceRelaxed) * amount, true);
          setExp("sad", faceSad * amount, true);
          setExp("angry", faceAngry * amount, true);

          // eyes widen the closer she gets, plus the "perk up" and nod accents
          setExp(
            "surprised",
            ((0.04 + 0.16 * approach + 0.3 * perk + 0.1 * nod) * L + faceSurprised) * amount,
            true
          );

          // blush (only if the model has one): grows as she gets closer
          const blushName = em.getExpression("blush")
            ? "blush"
            : em.getExpression("Blush")
              ? "Blush"
              : null;
          const blushTrack = blushName ? em.getExpressionTrackName(blushName) : null;
          if (blushName && (isSpeaking || listeningRef.current || currentIsLooping ||
              !blushTrack || !authoredTracks.has(blushTrack))) {
            em.setValue(
              blushName,
              Math.min(1, (0.12 + 0.55 * approach) * L * amount + faceBlush * amount)
            );
          }
        }

        vrm.scene.position.y =
          baseModelY + Math.sin(elapsed * 1.5) * 0.0015;

        // Steps toward the screen when she starts listening, then keeps
        // creeping closer and closer the longer she listens.
        vrm.scene.position.z =
          baseModelZ + L * (desktopMode
            ? Math.min((desktopPortrait?.height ?? 1.5) * 0.12, 0.035 + APPROACH.distance * approach * 0.18)
            : (0.1 + APPROACH.distance * approach));

        vrm.scene.rotation.y =
          baseModelRotationY + Math.sin(elapsed * 0.35) * 0.008;

        if (em) {
          const names = em.expressions.map(
            (item: any) => item.expressionName
          );

          const blinkName = names.includes("blink")
            ? "blink"
            : names.includes("Blink")
              ? "Blink"
              : null;

          if (elapsed >= nextBlink && blinkStart < 0) {
            blinkStart = elapsed;
          }

          if (blinkName && blinkStart >= 0) {
            const bt = (elapsed - blinkStart) / blinkDuration;

            const weight =
              bt < 0.5
                ? Math.sin((bt / 0.5) * (Math.PI / 2))
                : Math.cos(((bt - 0.5) / 0.5) * (Math.PI / 2));

            em.setValue(blinkName, Math.max(0, weight));

            if (bt >= 1) {
              em.setValue(blinkName, 0);
              blinkStart = -1;
              nextBlink = elapsed + 2.5 + Math.random() * 3;
            }
          }
        }

        vrm.update(delta);
      }

      renderer.render(scene, camera);
    };

    render();

    const resize = () => {
      if (!mount.clientWidth || !mount.clientHeight) return;

      camera.aspect = mount.clientWidth / mount.clientHeight;
      if (desktopMode) frameDesktopPortrait();
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    return () => {
      disposed = true;
      window.removeEventListener("anime-assistant-thinking-start", handleThinkingStart);
      window.removeEventListener("anime-assistant-audio-unlock", handleAudioUnlock);
      cancelAnimationFrame(frameId);
      observer.disconnect();
      playRef.current = null;

      window.removeEventListener(
        "anime-assistant-listen-start",
        handleListenStart
      );
      window.removeEventListener(
        "anime-assistant-listen-stop",
        handleListenStop
      );
      window.removeEventListener(
        "anime-assistant-audio-start",
        handleSpeechStart
      );
      window.removeEventListener("serie-live-audio", handleLiveAudio);
      window.removeEventListener("anime-assistant-speaking-phrase", handleSpeakingPhrase);
      window.removeEventListener("anime-assistant-stop", handleSpeechStop);

      speechSource?.disconnect();
      speechAnalyser?.disconnect();
      void speechContext?.close();

      if (mixer) {
        mixer.removeEventListener("finished", onAnimationFinished);
        mixer.stopAllAction();

        if (vrm) {
          mixer.uncacheRoot(vrm.scene);
        }
      }

      renderer.dispose();

      if (renderer.domElement.parentElement === mount) {
        mount.removeChild(renderer.domElement);
      }

      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();

          const materials = Array.isArray(object.material)
            ? object.material
            : [object.material];

          materials.forEach((material) => material.dispose());
        }
      });
    };
  }, []);

  useEffect(() => {
    if (!animationCommand) return;
    if (commandIdRef.current === animationCommand.id) return;

    commandIdRef.current = animationCommand.id;

    playRef.current?.(
      animationCommand.name,
      animationCommand.loop ?? animationCommand.name === "Thinking",
      true
    );
  }, [animationCommand]);

  return (
    <div className="relative h-full min-h-0 w-full">
      <button
        type="button"
        onClick={() => setSettingsOpen((open) => !open)}
        aria-label="Avatar settings"
        title="Avatar settings"
        className={desktopMode ? "serie-portrait-settings" : "absolute right-4 top-20 z-20 rounded-full border border-white/10 bg-black/35 px-3 py-2 text-sm text-white/75 backdrop-blur-xl hover:bg-white/10"}
      >
        {desktopMode ? "âš™" : "âš™ Settings"}
      </button>

      {settingsOpen && (
        <div className={`absolute right-4 ${desktopMode ? "top-12" : "top-32"} z-30 max-h-[75vh] w-56 overflow-y-auto rounded-xl border border-white/10 bg-[#111421]/95 p-3 text-white shadow-xl backdrop-blur-xl`}>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium">Animation testing</span>

            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              aria-label="Close settings"
              className="text-white/60 hover:text-white"
            >
              âœ•
            </button>
          </div>

          <select
            value={selectedAnimation}
            onChange={(event) =>
              playRef.current?.(event.target.value as AnimationName)
            }
            className="w-full rounded-lg border border-white/10 bg-[#272b40] p-2 text-sm"
          >
            {ANIMATIONS.map((name) => (
              <option key={name} value={name} disabled={clipReport[name]?.state !== "ready"}>
                {name}{clipReport[name]?.state === "ready"
                  ? ` (${clipReport[name]?.duration?.toFixed(1)}s)`
                  : clipReport[name]?.state === "failed" ? " â€” failed" : " â€” loading"}
              </option>
            ))}
          </select>

          <p className="mt-2 text-xs text-white/65">
            Playing: {selectedAnimation} Â· {Object.values(clipReport).filter(c => c.state === "ready").length}/{ANIMATIONS.length} ready
          </p>
          {ANIMATIONS.some(n => clipReport[n]?.state === "failed") && (
            <p className="mt-1 text-xs text-amber-300">
              Failed: {ANIMATIONS.filter(n => clipReport[n]?.state === "failed").join(", ")}
            </p>
          )}
          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("anime-assistant-listen-start")
              )
            }
            className="mt-2 w-full rounded-lg bg-white/10 p-2 text-xs hover:bg-white/15"
          >
            Test listening pose
          </button>

          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("anime-assistant-listen-stop")
              )
            }
            className="mt-1 w-full rounded-lg bg-white/10 p-2 text-xs hover:bg-white/15"
          >
            Stop listening pose
          </button>

          {SETTINGS_FIELDS.map((f) => (
            <label
              key={f.label}
              className="mt-2 block text-[11px] text-white/60"
            >
              {f.label}: {f.obj[f.key].toFixed(2)}
              <input
                type="range"
                min={f.min}
                max={f.max}
                step={0.05}
                value={f.obj[f.key]}
                onChange={(e) => {
                  f.obj[f.key] = Number(e.target.value);
                  setTick((t) => t + 1);
                }}
                className="w-full"
              />
            </label>
          ))}

          {TUNER_FIELDS.map((f) => (
            <label
              key={f.label}
              className="mt-2 block text-[11px] text-white/60"
            >
              {f.label}: {LISTEN_POSE[f.bone][f.axis].toFixed(2)}
              <input
                type="range"
                min={f.min}
                max={f.max}
                step={0.01}
                value={LISTEN_POSE[f.bone][f.axis]}
                onChange={(e) => {
                  LISTEN_POSE[f.bone][f.axis] = Number(e.target.value);
                  setTick((t) => t + 1);
                }}
                className="w-full"
              />
            </label>
          ))}

          <button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(
                JSON.stringify(
                  {
                    pose: LISTEN_POSE,
                    approach: APPROACH,
                    expressiveness: EXPRESS,
                  },
                  null,
                  2
                )
              )
            }
            className="mt-2 w-full rounded-lg bg-pink-500/30 p-2 text-xs hover:bg-pink-500/40"
          >
            Copy pose values
          </button>

          <p className="mt-2 text-xs text-white/50">{status}</p>
        </div>
      )}

      <div ref={mountRef} className={desktopMode ? "h-full w-full serie-portrait-canvas" : "h-full w-full"} />
    </div>
  );
}
