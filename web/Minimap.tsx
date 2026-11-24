/**
 * Small SVG drawing of the whole tree: one dot per message, roots at the
 * top. The path to the selected message is highlighted; clicking a dot
 * selects that message.
 */
import type { ChildIndex } from "../shared/tree.ts";
import { minimapLayout } from "./navigation.ts";

const STEP_X = 18;
const STEP_Y = 22;
const PAD = 10;

export interface MinimapProps {
  children: ChildIndex;
  selected: string | null;
  pathIds: ReadonlySet<string>;
  select(id: string): void;
}

/** Render the tree overview. */
export function Minimap({ children, selected, pathIds, select }: MinimapProps) {
  const { points, columns, rows } = minimapLayout(children);
  if (points.length === 0) return <p className="muted">No messages yet.</p>;
  const width = Math.max(1, columns) * STEP_X + PAD;
  const height = rows * STEP_Y + PAD;
  const px = (x: number) => PAD + x * STEP_X;
  const py = (y: number) => PAD + y * STEP_Y;
  return (
    <svg className="minimap" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {points.map(
        (point) =>
          point.parent && (
            <line
              key={`edge-${point.node.id}`}
              className={pathIds.has(point.node.id) ? "edge on-path" : "edge"}
              x1={px(point.parent.x)}
              y1={py(point.parent.y)}
              x2={px(point.x)}
              y2={py(point.y)}
            />
          ),
      )}
      {points.map((point) => {
        const classes = ["dot", point.node.role, point.node.status];
        if (pathIds.has(point.node.id)) classes.push("on-path");
        if (point.node.id === selected) classes.push("selected");
        return (
          <circle
            key={point.node.id}
            className={classes.join(" ")}
            data-node={point.node.id}
            cx={px(point.x)}
            cy={py(point.y)}
            r={point.node.id === selected ? 6 : 4.5}
            onClick={() => select(point.node.id)}
          >
            <title>{`${point.node.role}: ${point.node.content.slice(0, 120)}`}</title>
          </circle>
        );
      })}
    </svg>
  );
}
