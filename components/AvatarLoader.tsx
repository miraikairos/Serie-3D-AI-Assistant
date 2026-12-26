
"use client";

import dynamic from "next/dynamic";
import type { AnimationCommand } from "./Avatar";

const Avatar = dynamic(() => import("./Avatar"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center text-white/70">
      Loading your anime assistant...
    </div>
  ),
});

type Props = {
  animationCommand?: AnimationCommand | null;
  onAnimationDone?: () => void;
  desktopMode?: boolean;
};

export default function AvatarLoader(props: Props) {
  return <Avatar {...props} />;
}
