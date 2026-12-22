<script lang="ts">
// Each block is drawn on its own, so the picker's parts need a name no other block has.
let made = 0;
</script>

<script setup lang="ts">
import { NodeViewContent, NodeViewWrapper, nodeViewProps } from "@tiptap/vue-3";
import { languageAttr, languageChoices, languageId } from "~/utils/together/docEditor";

// A code block as the editor shows it: the code, and a picker for its language.
const props = defineProps(nodeViewProps);
const id = `doc-code-${++made}`;
const choices = computed(() => languageChoices(props.node.attrs.language));
const language = computed({
  get: () => languageId(props.node.attrs.language),
  set: (value) => props.updateAttributes({ language: languageAttr(value) }),
});
</script>

<template>
  <NodeViewWrapper class="doc-code">
    <div class="doc-code-bar" contenteditable="false">
      <UiSelect :id="id" v-model="language" label="Language" :options="choices" />
    </div>
    <pre><NodeViewContent as="code" /></pre>
  </NodeViewWrapper>
</template>
