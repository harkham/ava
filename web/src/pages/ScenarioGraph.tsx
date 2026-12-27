// A scenario's graph (React Flow, loaded only on the scenario pages). When editing: you move the steps, drag a link
// from one step to another, click a link to set it. On a run's page: the same map, colored by the state of each step.
// The steps themselves (agent, instructions) are set in the list.
import { useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  applyNodeChanges,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { END, type AgentSummary, type ScenarioLink, type ScenarioStep, type StepState } from '../api';
import { LinkFields, NODE_H, NODE_W, StepMarker, autoLayout, backLinks, isQuestion, linkText, stepLook, stepName, wasTaken, type MarkerState } from '../scenario';
import { t } from '../language';

type StepNodeData = { n: number | string; title: string; detail: string; marker: MarkerState; badges: string[]; selected: boolean };

function StepNode({ data }: NodeProps<Node<StepNodeData>>) {
  return (
    <div className={`flow-node${data.selected ? ' selected' : ''}`}>
      <Handle type="target" position={Position.Top} />
      {/* On the side: the loops back and the links to “End”, so as not to cross what comes next. */}
      <Handle type="target" position={Position.Right} id="side-in" className="flow-side-handle" />
      <StepMarker n={data.n} state={data.marker} />
      <div className="flow-node-text">
        <strong>{data.title}</strong>
        <small>{data.detail}</small>
        {data.badges.length > 0 && (
          <span className="flow-node-badges">
            {data.badges.map((b) => (
              <span key={b} className="badge muted">
                {b}
              </span>
            ))}
          </span>
        )}
      </div>
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" position={Position.Right} id="side-out" className="flow-side-handle" />
    </div>
  );
}

function EndNode() {
  return (
    <div className="flow-end">
      <Handle type="target" position={Position.Left} />
      {t('End')}
    </div>
  );
}

const nodeTypes = { step: StepNode, fin: EndNode };
// “End”: one badge per link that leads to it, next to its step (plus a free one, to drag new links from when editing).
const END_NODE = 'fin-du-scenario';
const endNodeOf = (index: number) => `fin-${index}`;
const short = (text: string, max = 46) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export default function ScenarioGraph({
  steps,
  links,
  agents,
  states,
  running = false,
  selectedStep,
  onStepsChange,
  onLinksChange,
  onSelectStep,
}: {
  steps: ScenarioStep[];
  links: ScenarioLink[];
  agents: AgentSummary[] | undefined;
  /** On a run's page: the state of each step (read-only). */
  states?: Record<string, StepState>;
  running?: boolean;
  selectedStep?: string | null;
  onStepsChange?: (steps: ScenarioStep[]) => void;
  onLinksChange?: (links: ScenarioLink[]) => void;
  onSelectStep?: (id: string) => void;
}) {
  const editable = !!onLinksChange;
  const back = useMemo(() => backLinks(steps, links), [steps, links]);
  const [selectedLink, setSelectedLink] = useState<number | null>(null);

  const built = useMemo((): Node[] => {
    const auto = autoLayout(steps, links);
    const nodes: Node[] = steps.map((step, i) => {
      const state = states?.[step.id];
      const look = state ? stepLook(state.status, running) : null;
      const badges = [step.forEach ? t('for each') : '', state?.choice ? t('“{text}”', { text: state.choice }) : '', state?.items ? `${state.items.done}/${state.items.total}` : '']
        .concat(state && state.runIds.length > 1 && !step.forEach ? [t('{n} times', { n: state.runIds.length })] : [])
        .filter(Boolean);
      return {
        id: step.id,
        type: 'step',
        position: step.position ?? auto.get(step.id)!,
        data: {
          n: i + 1,
          title: stepName(step, agents),
          detail: look ? look.label : short(step.task || (isQuestion(step) ? t('Question to write') : t('Its usual task'))),
          marker: look ? look.marker : step.agent || isQuestion(step) ? 'ready' : 'todo',
          badges,
          selected: selectedStep === step.id,
        },
      };
    });
    const placed = new Map(nodes.map((n) => [n.id, n.position]));
    const perStep = new Map<string, number>();
    links.forEach((link, i) => {
      if (link.to !== END) return;
      const source = placed.get(link.from);
      if (!source) return;
      const k = perStep.get(link.from) ?? 0;
      perStep.set(link.from, k + 1);
      nodes.push({ id: endNodeOf(i), type: 'fin', position: { x: source.x + NODE_W + 120, y: source.y + 18 + k * 40 }, data: {}, draggable: false, connectable: false });
    });
    if (editable) {
      const bottom = Math.max(...nodes.map((n) => n.position.y)) + NODE_H + 60;
      nodes.push({ id: END_NODE, type: 'fin', position: { x: NODE_W / 2 - 24, y: bottom }, data: {}, draggable: false });
    }
    return nodes;
  }, [steps, links, agents, states, running, selectedStep, editable]);

  // The positions while a step is being dragged (saved in the steps when it is dropped).
  const [nodes, setNodes] = useState<Node[]>(built);
  useEffect(() => setNodes(built), [built]);

  const edges: Edge[] = links.map((link, i) => {
    const isBack = back.has(link);
    const from = steps.find((s) => s.id === link.from);
    const tone = link.when === 'erreur' ? 'bad' : isBack ? 'loop' : link.when === 'choix' ? 'choice' : '';
    const taken = states ? wasTaken(link, links, states) : false;
    const side = isBack || link.to === END;
    return {
      id: `l${i}`,
      source: link.from,
      target: link.to === END ? endNodeOf(i) : link.to,
      ...(side ? { sourceHandle: 'side-out' } : {}),
      ...(isBack ? { targetHandle: 'side-in' } : {}),
      label: linkText(link, from, isBack) || undefined,
      className: `flow-edge ${tone}${states && !taken ? ' dim' : ''}`,
      animated: states ? states[link.from]?.status === 'en_cours' : false,
      selected: selectedLink === i,
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      ...(isBack ? { type: 'smoothstep' } : {}),
    };
  });

  const onNodesChange = (changes: NodeChange[]) => setNodes((current) => applyNodeChanges(changes, current));

  const onConnect = (connection: Connection) => {
    if (!editable || !connection.source || !connection.target) return;
    const to = connection.target === END_NODE || connection.target.startsWith('fin-') ? END : connection.target;
    const from = steps.find((s) => s.id === connection.source);
    const link: ScenarioLink = { from: connection.source, to, when: from && isQuestion(from) ? 'choix' : 'termine', ...(from && isQuestion(from) ? { choice: '' } : {}) };
    const next = [...links, link];
    if (backLinks(steps, next).has(link)) link.max = 2;
    onLinksChange!(next);
    setSelectedLink(next.length - 1);
  };

  // The height follows the diagram (roughly at actual size), between two limits.
  const ys = built.map((n) => n.position.y);
  const height = Math.round(Math.min(640, Math.max(240, (Math.max(...ys) - Math.min(...ys) + NODE_H) * 0.9 + 80)));

  const editing = selectedLink !== null && editable ? links[selectedLink] : undefined;
  const editingFrom = editing ? steps.find((s) => s.id === editing.from) : undefined;

  return (
    <div className="flow-wrap">
      <div className="flow-canvas" style={{ height }}>
        <ReactFlow
          // One step more or less: the diagram is fitted to the view again.
          key={steps.length}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStop={() => {
            // One step moved: they all keep their place (the automatic layout no longer moves them).
            onStepsChange?.(steps.map((s) => ({ ...s, position: nodes.find((n) => n.id === s.id)?.position ?? s.position })));
          }}
          onConnect={onConnect}
          onEdgeClick={(_event, edge) => setSelectedLink(Number(edge.id.slice(1)))}
          onNodeClick={(_event, node) => steps.some((s) => s.id === node.id) && onSelectStep?.(node.id)}
          onPaneClick={() => setSelectedLink(null)}
          nodesDraggable={editable}
          nodesConnectable={editable}
          edgesFocusable={editable}
          deleteKeyCode={null}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
          minZoom={0.3}
        >
          <Background gap={22} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      {editable &&
        (editing && editingFrom ? (
          <div className="flow-link-panel">
            <span className="muted small">
              {t('Link from step {editingFrom} · {editingFrom2}', { editingFrom: steps.indexOf(editingFrom) + 1, editingFrom2: stepName(editingFrom, agents) })}
            </span>
            <LinkFields
              link={editing}
              from={editingFrom}
              steps={steps}
              agents={agents}
              back={back.has(editing)}
              onChange={(link) => onLinksChange!(links.map((l, i) => (i === selectedLink ? link : l)))}
              onRemove={() => {
                onLinksChange!(links.filter((_, i) => i !== selectedLink));
                setSelectedLink(null);
              }}
            />
          </div>
        ) : (
          <p className="muted small flow-hint">
            {t('Drag a link from the bottom of a step to the top of another (or to “End”), click a link to set it up, move the steps as you like.')}
          </p>
        ))}
    </div>
  );
}
