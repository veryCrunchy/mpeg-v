import { defineComponent, h, type PropType, type VNode } from "vue";
import { drawShape, type Mark, type Measure } from "~/utils/together/board";
import type { Shape } from "~/utils/together/model";

const render = (mark: Mark): VNode =>
  h(mark.tag, mark.attrs, mark.children ? mark.children.map(render) : mark.text);

/**
 * Draws one shape from the same marks the export writes. A shape that has not
 * changed keeps its object, so the rest of the board is left alone when one moves.
 */
export default defineComponent({
  name: "TogetherBoardShape",
  props: {
    shape: { type: Object as PropType<Shape>, required: true },
    href: { type: String, default: "" },
    measure: { type: Function as PropType<Measure>, required: true },
  },
  setup(props) {
    return () =>
      drawShape(props.shape, { measure: props.measure, href: () => props.href }).map(render);
  },
});
