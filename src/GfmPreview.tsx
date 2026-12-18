import type { FootnoteDefinition, Nodes, TableRow } from "mdast";
import { parseGfm } from "./readGfm";
import type { ReactNode } from "react";

// Only the preview uses the tree. Copy, save and export keep the user's original Markdown.
// Do not spread node data into JSX, render HTML, or let source text choose element names.
export default function renderGfm(
  content: string,
  blockedImage: string,
  link: (href: string | undefined, children: ReactNode) => ReactNode,
) {
  const links = new Map<string, string>();
  const footnotes = new Map<string, FootnoteDefinition>();
  const cited = new Map<string, number>();

  function index(node: Nodes) {
    if (node.type === "definition" && !links.has(node.identifier)) links.set(node.identifier, node.url);
    if (node.type === "footnoteDefinition" && !footnotes.has(node.identifier)) footnotes.set(node.identifier, node);
    if ("children" in node) node.children.forEach(index);
  }

  function render(node: Nodes, key: number): ReactNode {
    const children = () => "children" in node ? node.children.map(render) : null;
    switch (node.type) {
      case "text": return node.value;
      case "break": return <br key={key} />;
      case "thematicBreak": return <hr key={key} />;
      case "paragraph": return <p key={key}>{children()}</p>;
      case "blockquote": return <blockquote key={key}>{children()}</blockquote>;
      case "strong": return <strong key={key}>{children()}</strong>;
      case "emphasis": return <em key={key}>{children()}</em>;
      case "delete": return <del key={key}>{children()}</del>;
      case "inlineCode": return <code key={key}>{node.value}</code>;
      case "code": return <pre key={key}><code>{node.value}{"\n"}</code></pre>;
      case "heading":
        switch (node.depth) {
          case 1: return <h1 key={key}>{children()}</h1>;
          case 2: return <h2 key={key}>{children()}</h2>;
          case 3: return <h3 key={key}>{children()}</h3>;
          case 4: return <h4 key={key}>{children()}</h4>;
          case 5: return <h5 key={key}>{children()}</h5>;
          case 6: return <h6 key={key}>{children()}</h6>;
        }
        return null;
      case "list":
        return node.ordered
          ? <ol key={key} start={node.start ?? undefined}>{children()}</ol>
          : <ul key={key}>{children()}</ul>;
      case "listItem":
        return <li key={key}>
          {typeof node.checked === "boolean" && <input type="checkbox" checked={node.checked} disabled />}
          {node.children.map((part, i) => part.type === "paragraph" && !node.spread
            ? part.children.map(render) : render(part, i))}
        </li>;
      case "table": {
        const [header, ...rows] = node.children;
        const row = (item: TableRow, i: number) => <tr key={i}>{header.children.map((_, col) => {
          const body = item.children[col]?.children.map(render);
          const align = node.align?.[col] ?? undefined;
          return item === header ? <th key={col} align={align}>{body}</th> : <td key={col} align={align}>{body}</td>;
        })}</tr>;
        return <table key={key}><thead>{row(header, 0)}</thead><tbody>{rows.map(row)}</tbody></table>;
      }
      case "link":
      case "linkReference": {
        const url = node.type === "link" ? node.url : links.get(node.identifier);
        return <span key={key}>{link(url, children())}</span>;
      }
      case "image":
      case "imageReference": {
        const url = node.type === "image" ? node.url : links.get(node.identifier);
        return <span className="prompt-remote-image" key={key}>{blockedImage.replace("{alt}", node.alt || url || "")}</span>;
      }
      case "footnoteReference":
        if (!cited.has(node.identifier)) cited.set(node.identifier, cited.size + 1);
        return <sup key={key}>{cited.get(node.identifier)}</sup>;
      default: return null;
    }
  }

  try {
    const tree = parseGfm(content);
    index(tree);
    const body = tree.children.map(render);
    // Iterating the map also handles references in footnotes, once per identifier.
    const notes: ReactNode[] = [];
    for (const [id, number] of cited) {
      const note = footnotes.get(id);
      if (note) notes.push(<li key={id} value={number}>{note.children.map(render)}</li>);
    }
    return <>{body}{notes.length > 0 && <section data-footnotes=""><ol>{notes}</ol></section>}</>;
  } catch {
    // Pathologically nested input can exhaust the parser stack. Keep the text readable.
    return <pre>{content}</pre>;
  }
}
