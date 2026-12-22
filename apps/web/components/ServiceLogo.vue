<script setup lang="ts">
// Logos from Simple Icons (CC0), in each brand's own colour. Only these six
// files are bundled, not the whole collection. Add a service by importing its
// file here, never by drawing a path.
import apple from "simple-icons/icons/applemusic.svg?raw";
import deezer from "simple-icons/icons/deezer.svg?raw";
import musicbrainz from "simple-icons/icons/musicbrainz.svg?raw";
import shazam from "simple-icons/icons/shazam.svg?raw";
import spotify from "simple-icons/icons/spotify.svg?raw";
import youtube from "simple-icons/icons/youtube.svg?raw";
import { type SongService, songServices } from "~/utils/core/song";

const props = defineProps<{ service: SongService }>();
const files: Record<SongService, string> = { apple, spotify, youtube, deezer, shazam, musicbrainz };
const path = computed(() => files[props.service].match(/ d="([^"]+)"/)?.[1] ?? "");
</script>
<template>
  <svg class="service-logo" viewBox="0 0 24 24" aria-hidden="true" :style="{ color: songServices[service].color }"><path :d="path" fill="currentColor" /></svg>
</template>
