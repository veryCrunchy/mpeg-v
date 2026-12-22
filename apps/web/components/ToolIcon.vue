<script setup lang="ts">
// Interface icons come from Lucide (ISC) and the Discord logo from Simple
// Icons (CC0). Add new icons from those sets rather than drawing paths here.
import {
  ArrowRight,
  AudioLines,
  CodeXml,
  FileArchive,
  FileText,
  Image,
  Lock,
  Menu,
  Monitor,
  SquarePlay,
  Upload,
  User,
  X,
} from "lucide-vue-next";
// Only this one file is bundled, not the whole logo collection.
import discordLogo from "simple-icons/icons/discord.svg?raw";
const discordPath = discordLogo.match(/ d="([^"]+)"/)?.[1] ?? "";
const props = defineProps<{ kind?: string }>();
const icons: Record<string, typeof ArrowRight> = {
  archive: FileArchive,
  arrow: ArrowRight,
  audio: AudioLines,
  close: X,
  code: CodeXml,
  device: Monitor,
  file: FileText,
  image: Image,
  lock: Lock,
  menu: Menu,
  person: User,
  upload: Upload,
  video: SquarePlay,
};
const icon = computed(() => (props.kind ? icons[props.kind] : undefined));
</script>
<template>
  <component :is="icon" v-if="icon" :stroke-width="1.75" aria-hidden="true" />
  <svg v-else viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path :d="discordPath" />
  </svg>
</template>
