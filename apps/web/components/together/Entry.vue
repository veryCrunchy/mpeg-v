<script setup lang="ts">
import { GUEST_NAME, guestName, NAME_MAX, newRoomId, PUBLIC_ROOM } from "~/utils/together/entry";

/**
 * The way into a room on the website: a name to go by, and which room. The
 * public room is the same for everyone; a private one is made here and only
 * reached through its link.
 */
const props = defineProps<{
  /** The name used last time. */
  name: string;
  /** A private room this person already has a way into: from an invite link, or the one they are in. */
  linked?: string;
  /** The room they are in right now, when they are changing rooms. */
  current?: string;
}>();
const emit = defineEmits<{
  enter: [choice: { room: string; name: string }];
  cancel: [];
}>();
type Kind = "linked" | "public" | "private";
const typed = ref(props.name);
const kind = ref<Kind>(props.linked ? "linked" : props.current === PUBLIC_ROOM || !props.current ? "public" : "private");
const here = computed(() => Boolean(props.linked) && props.linked === props.current);
const kinds = computed<[Kind, string][]>(() => [
  ...(props.linked ? [["linked", here.value ? "This room" : "Invited"] as [Kind, string]] : []),
  ["public", "Public"],
  ["private", props.linked ? "New private" : "Private"],
]);
const note = computed(() =>
  kind.value === "public"
    ? "Everyone who opens the public room on this site is in it."
    : kind.value === "private"
    ? "Only people you send the link to can join."
    : here.value
    ? "Only people with its link can join."
    : "Someone sent you the link to this room.");
const action = computed(() =>
  kind.value === "private" ? "Create room" : kind.value === "linked" && here.value ? "Stay" : "Join");
const field = ref<HTMLInputElement>();
onMounted(() => field.value?.focus());
function enter() {
  emit("enter", {
    room: kind.value === "public" ? PUBLIC_ROOM : kind.value === "private" ? newRoomId() : props.linked!,
    name: guestName(typed.value),
  });
}
</script>
<template>
  <form class="together together-entry" aria-labelledby="together-entry-title" @submit.prevent="enter">
    <div class="together-entry-box">
      <h2 id="together-entry-title">Shared room</h2>
      <label class="row">
        <span>Your name</span>
        <input
          ref="field"
          v-model="typed"
          class="text-input"
          type="text"
          :maxlength="NAME_MAX"
          :placeholder="GUEST_NAME"
          autocomplete="nickname"
          enterkeyhint="go"
        />
      </label>
      <div class="row">
        <span>Room</span>
        <UiSegment v-model="kind" label="Room" :options="kinds" />
      </div>
      <p class="together-entry-note">{{ note }}</p>
      <div class="together-entry-actions">
        <button type="submit" class="button button-primary">{{ action }}</button>
        <button v-if="current" type="button" class="button button-quiet" @click="emit('cancel')">Cancel</button>
      </div>
    </div>
  </form>
</template>
