import { getClient } from "azure-devops-extension-api";
import {
  FieldType,
  QueryExpand,
  QueryType,
  WorkItemErrorPolicy,
  WorkItemTrackingRestClient,
  type WorkItem,
  type WorkItemBatchGetRequest,
  type WorkItemFieldReference,
  type WorkItemLink
} from "azure-devops-extension-api/WorkItemTracking";

import type { QueryChartData } from "../rendering/queryChart";
import type { QueryCountData } from "../rendering/queryTile";
import { trimTreeToDepth, type WorkItemTreeData, type WorkItemTreeItem } from "../rendering/workItemTree";
import type { LinkedWorkItem, LinkedWorkItemsResult } from "./LinkedWorkItem";
import { workItemIdsForArtifactUri } from "./artifactUriQueryResult";
import { orderLinkedWorkItems } from "./linkedWorkItemOrder";
import type { QueryTreeData } from "../rendering/queryTree";
import { queryTreeFromRelations, treeLinksFromRelations, workItemTreeWiql } from "./workItemTreeQuery";

export interface QueryTableColumn {
  readonly name: string;
  readonly referenceName: string;
}

export interface QueryTableRow {
  readonly id: number;
  readonly values: ReadonlyMap<string, string>;
  /** Nested rows, present only for hierarchical (tree) query results. */
  readonly children?: readonly QueryTableRow[];
}

export interface QueryTableResult {
  readonly columns: readonly QueryTableColumn[];
  readonly name?: string;
  readonly rows: readonly QueryTableRow[];
  /**
   * Reference names of columns whose values are rich HTML (e.g. Description,
   * Acceptance Criteria, History). Their markup is flattened to plain text.
   */
  readonly htmlColumns?: ReadonlySet<string>;
  /** True when `rows` is a hierarchy of parent/child work items to render as a tree. */
  readonly isTree?: boolean;
  /** Inline SVG markup for each work item type name, shown before the title. */
  readonly icons?: ReadonlyMap<string, string>;
}

interface MutableTreeRow {
  readonly id: number;
  readonly values: ReadonlyMap<string, string>;
  readonly children: MutableTreeRow[];
}

export interface WorkItemBadgeDetails {
  readonly id: number;
  readonly state?: string;
  readonly title?: string;
  readonly type?: string;
}

const DEFAULT_COLUMNS: readonly QueryTableColumn[] = [
  { name: "ID", referenceName: "System.Id" },
  { name: "Work Item Type", referenceName: "System.WorkItemType" },
  { name: "Title", referenceName: "System.Title" },
  { name: "State", referenceName: "System.State" },
  { name: "Assigned To", referenceName: "System.AssignedTo" }
];

const BADGE_FIELDS = [
  "System.WorkItemType",
  "System.Title",
  "System.State"
];

const QUERY_TOP = 200;

/**
 * Most ids a query tile counts. A query run returns ids only, so this costs
 * one request whatever the number; 20,000 is the most a WIQL run returns.
 */
const COUNT_QUERY_TOP = 20_000;

/**
 * Most work items a query chart counts. A chart is a summary, so it reads more
 * than a table shows, in batches of the work items API's 200-id limit.
 */
const CHART_QUERY_TOP = 1000;
const WORK_ITEMS_BATCH = 200;

/**
 * Most work items a work item tree reads. The diagram draws far fewer (see
 * MAX_TREE_NODES); reading more lets `types` and `hideDone` filter a large
 * tree before it is capped.
 */
const TREE_ITEMS_TOP = 1000;
const TREE_FIELDS = [
  "System.WorkItemType",
  "System.Title",
  "System.State",
  "System.TeamProject"
];

interface StateStyle {
  readonly category: string;
  readonly color: string;
}

const LINKED_WORK_ITEM_FIELDS = [
  "System.WorkItemType",
  "System.Title",
  "System.State",
  "System.AssignedTo"
];

export class AzureDevOpsWorkItemClient {
  private readonly client = getClient(WorkItemTrackingRestClient);
  private fieldTypesPromise?: Promise<ReadonlyMap<string, FieldType>>;
  private typeIconsPromise?: Promise<ReadonlyMap<string, { icon: string; color: string }>>;
  private readonly iconSvgCache = new Map<string, Promise<string | undefined>>();
  private readonly stateCategoryCache = new Map<string, Promise<ReadonlyMap<string, string>>>();
  private readonly stateStyleCache = new Map<string, Promise<ReadonlyMap<string, StateStyle>>>();

  public constructor(private readonly projectName: string) {}

  public async getWorkItemBadgeDetails(id: number): Promise<WorkItemBadgeDetails> {
    const workItem = await this.client.getWorkItem(id, this.projectName, BADGE_FIELDS);

    return {
      id,
      state: fieldValue(workItem, "System.State"),
      title: fieldValue(workItem, "System.Title"),
      type: fieldValue(workItem, "System.WorkItemType")
    };
  }

  /**
   * The work items linking to a wiki page, given the page's artifact URI.
   *
   * Scoped to this project, like every other call here, so the type icons
   * resolve and the ids are openable in the current form host. A work item in
   * another project may also link the page; that is rare and is left out rather
   * than shown as a row that cannot be opened.
   */
  public async getLinkedWorkItems(artifactUri: string): Promise<LinkedWorkItemsResult> {
    const query = await this.client.queryWorkItemsForArtifactUris(
      { artifactUris: [artifactUri] },
      this.projectName
    );
    const ids = [...workItemIdsForArtifactUri(query, artifactUri)];
    if (ids.length === 0) {
      return { items: [] };
    }

    // Omit rather than fail: a link can outlive the work item it points at, and
    // one deleted item should not blank the whole list.
    const workItems = await this.client.getWorkItems(
      ids,
      this.projectName,
      LINKED_WORK_ITEM_FIELDS,
      undefined,
      undefined,
      WorkItemErrorPolicy.Omit
    );

    const bare = workItems.map((workItem) => ({
      id: workItem.id,
      assignedToName: fieldValue(workItem, "System.AssignedTo"),
      state: fieldValue(workItem, "System.State"),
      title: fieldValue(workItem, "System.Title"),
      type: fieldValue(workItem, "System.WorkItemType")
    }));

    const typeNames = new Set(
      bare.map((item) => item.type).filter((type): type is string => Boolean(type))
    );

    const [icons, categories] = await Promise.all([
      this.resolveTypeIcons(typeNames),
      this.resolveStateCategories(typeNames)
    ]);

    const items: LinkedWorkItem[] = bare.map((item) => ({
      ...item,
      stateCategory: item.type && item.state ? categories.get(stateKey(item.type, item.state)) : undefined
    }));

    return { icons, items: orderLinkedWorkItems(items) };
  }

  public async getQueryTable(queryId: string): Promise<QueryTableResult> {
    const [queryDefinition, queryResult] = await Promise.all([
      this.client.getQuery(this.projectName, queryId, QueryExpand.All).catch(() => undefined),
      this.client.queryById(queryId, this.projectName, undefined, true, QUERY_TOP)
    ]);
    const columns = normalizeColumns(queryResult.columns.length > 0 ? queryResult.columns : queryDefinition?.columns);
    const htmlColumns = await this.resolveHtmlColumns(columns);

    // Tree queries return parent/child links in workItemRelations; flat queries
    // return a plain workItems list. OneHop still renders as a flat table.
    const relations = queryResult.workItemRelations ?? [];
    const isTree = queryResult.queryType === QueryType.Tree && relations.length > 0;

    const ids = isTree
      ? relationTargetIds(relations)
      : queryResult.workItems?.length > 0
        ? queryResult.workItems.map((workItem) => workItem.id)
        : queryRelationIds(relations);

    if (ids.length === 0) {
      return {
        columns,
        htmlColumns,
        name: queryDefinition?.name,
        rows: []
      };
    }

    // Always fetch the work item type so the title can show its icon, even when
    // the type isn't one of the query's visible columns.
    const fields = [...new Set([...columns.map((column) => column.referenceName), "System.WorkItemType"])];
    const workItems = await this.client.getWorkItems(
      ids,
      this.projectName,
      fields,
      undefined,
      undefined,
      WorkItemErrorPolicy.Omit
    );
    const workItemsById = new Map(workItems.map((workItem) => [workItem.id, workItem]));
    const rowsById = new Map(
      [...workItemsById.values()].map((workItem) => [workItem.id, toQueryTableRow(workItem, columns)])
    );

    const rows = isTree
      ? buildTreeRows(relations, rowsById)
      : ids
          .map((id) => rowsById.get(id))
          .filter((row): row is QueryTableRow => Boolean(row));

    const typeNames = new Set(
      workItems
        .map((workItem) => fieldValue(workItem, "System.WorkItemType"))
        .filter((type): type is string => Boolean(type))
    );
    const icons = await this.resolveTypeIcons(typeNames);

    return {
      columns,
      htmlColumns,
      icons,
      isTree,
      name: queryDefinition?.name,
      rows
    };
  }

  /**
   * The display value of one field for every work item a saved query returns,
   * for a query chart. Tree and one-hop queries count every item they contain
   * (each once); the caller says so under the chart.
   */
  /**
   * How many work items a saved query returns: the ids of one query run,
   * counted once each. No work item is read.
   */
  public async getQueryCount(queryId: string): Promise<QueryCountData> {
    const [queryDefinition, queryResult] = await Promise.all([
      this.client.getQuery(this.projectName, queryId, QueryExpand.None).catch(() => undefined),
      this.client.queryById(queryId, this.projectName, undefined, true, COUNT_QUERY_TOP)
    ]);
    const relations = queryResult.workItemRelations ?? [];
    const ids = queryResult.workItems?.length > 0
      ? queryResult.workItems.map((workItem) => workItem.id)
      : queryResult.queryType === QueryType.Tree
        ? relationTargetIds(relations)
        : queryRelationIds(relations);
    const count = new Set(ids).size;
    return { name: queryDefinition?.name, count, truncated: ids.length >= COUNT_QUERY_TOP };
  }

  public async getQueryFieldValues(queryId: string, field: string): Promise<QueryChartData> {
    const [queryDefinition, queryResult] = await Promise.all([
      this.client.getQuery(this.projectName, queryId, QueryExpand.None).catch(() => undefined),
      this.client.queryById(queryId, this.projectName, undefined, true, CHART_QUERY_TOP)
    ]);

    const relations = queryResult.workItemRelations ?? [];
    const queryKind = queryResult.queryType === QueryType.Tree
      ? "tree"
      : queryResult.queryType === QueryType.OneHop
        ? "oneHop"
        : "flat";
    const ids = queryResult.workItems?.length > 0
      ? queryResult.workItems.map((workItem) => workItem.id)
      : queryKind === "tree"
        ? relationTargetIds(relations)
        : queryRelationIds(relations);

    const values: string[] = [];
    for (let start = 0; start < ids.length; start += WORK_ITEMS_BATCH) {
      const workItems = await this.client.getWorkItems(
        ids.slice(start, start + WORK_ITEMS_BATCH),
        this.projectName,
        [field],
        undefined,
        undefined,
        WorkItemErrorPolicy.Omit
      );
      for (const workItem of workItems) {
        // Omitted (deleted or unreadable) items come back as null.
        if (workItem) {
          values.push(fieldValue(workItem, field) ?? "");
        }
      }
    }

    return {
      name: queryDefinition?.name,
      queryKind,
      truncated: ids.length >= CHART_QUERY_TOP,
      values
    };
  }

  /**
   * A work item and its descendants over parent–child links, for a work item
   * tree: one recursive WIQL link query, trimmed to `depth` here so only the
   * items drawn are read, then the items in batches of 200. Work items in
   * other projects are read too (the batch call is not scoped to a project),
   * and anything the reader cannot see is omitted rather than failing the tree.
   */
  public async getWorkItemTree(rootId: number, depth: number): Promise<WorkItemTreeData> {
    const result = await this.client.queryByWiql({ query: workItemTreeWiql(rootId) }, this.projectName);
    const trimmed = trimTreeToDepth(rootId, treeLinksFromRelations(result.workItemRelations ?? []), depth);
    const ids = trimmed.ids.slice(0, TREE_ITEMS_TOP);
    const read = new Set(ids);
    // Breadth-first ids, so the kept ones are a connected top of the tree.
    const links = trimmed.links.filter((link) => read.has(link.child));

    const items = await this.readTreeItems(ids);
    return { rootId, links, items, project: this.projectName, truncated: trimmed.ids.length > TREE_ITEMS_TOP };
  }

  /**
   * A tree's work items with what the diagram and list show: type, title,
   * state and its category and colour, the type's colour, and the project.
   * Read in batches of 200 with the batch call, which is not scoped to a
   * project, so items in other projects are read too; anything the reader
   * cannot see is omitted rather than failing the tree.
   */
  private async readTreeItems(ids: readonly number[]): Promise<WorkItemTreeItem[]> {
    const workItems: WorkItem[] = [];
    for (let start = 0; start < ids.length; start += WORK_ITEMS_BATCH) {
      const batch = await this.client.getWorkItemsBatch({
        ids: ids.slice(start, start + WORK_ITEMS_BATCH),
        fields: TREE_FIELDS,
        errorPolicy: WorkItemErrorPolicy.Omit
      } as WorkItemBatchGetRequest);
      // Omitted (deleted or unreadable) items come back as null.
      workItems.push(...batch.filter((workItem): workItem is WorkItem => Boolean(workItem)));
    }

    const [styles, typeDefinitions] = await Promise.all([
      this.resolveStateStyles(
        workItems.map((workItem) => ({
          project: fieldValue(workItem, "System.TeamProject") ?? this.projectName,
          type: fieldValue(workItem, "System.WorkItemType") ?? ""
        }))
      ),
      // Type colours for the list view; the same cached call the title icons use.
      this.getTypeIconDefinitions()
    ]);

    return workItems.map((workItem) => {
      const project = fieldValue(workItem, "System.TeamProject");
      const type = fieldValue(workItem, "System.WorkItemType");
      const state = fieldValue(workItem, "System.State");
      const style = type && state ? styles.get(`${project ?? this.projectName}|${type}|${state}`) : undefined;
      return {
        id: workItem.id,
        type,
        title: fieldValue(workItem, "System.Title"),
        state,
        category: style?.category,
        color: style?.color,
        typeColor: type ? typeDefinitions.get(type)?.color || undefined : undefined,
        project
      };
    });
  }

  /**
   * A saved tree query's work items for a query table drawn as a tree: one
   * query run (the same call a query table makes) gives the top-level items
   * and the parent–child links, then the items are read as for a work item
   * tree. A query that is not a tree query returns only its kind.
   */
  public async getQueryTree(queryId: string): Promise<QueryTreeData> {
    const [queryDefinition, queryResult] = await Promise.all([
      this.client.getQuery(this.projectName, queryId, QueryExpand.None).catch(() => undefined),
      this.client.queryById(queryId, this.projectName, undefined, true, TREE_ITEMS_TOP)
    ]);
    const name = queryDefinition?.name;
    if (queryResult.queryType !== QueryType.Tree) {
      return {
        name,
        queryKind: queryResult.queryType === QueryType.OneHop ? "oneHop" : "flat",
        roots: [],
        links: [],
        items: []
      };
    }

    const tree = queryTreeFromRelations(queryResult.workItemRelations ?? []);
    if (tree.otherLinkType) {
      return { name, queryKind: "otherTree", roots: [], links: [], items: [] };
    }
    const ids = tree.ids.slice(0, TREE_ITEMS_TOP);
    const items = await this.readTreeItems(ids);
    return {
      name,
      queryKind: "tree",
      roots: tree.roots,
      links: tree.links,
      items,
      project: this.projectName,
      truncated: tree.ids.length >= TREE_ITEMS_TOP
    };
  }

  /**
   * State category and colour keyed by `<project>|<type>|<state>`, each type's
   * states read once per session. Best-effort: without them the node is drawn
   * in the theme's default style.
   */
  private async resolveStateStyles(
    types: readonly { readonly project: string; readonly type: string }[]
  ): Promise<ReadonlyMap<string, StateStyle>> {
    const styles = new Map<string, StateStyle>();
    const unique = new Map(types.filter((entry) => entry.type).map((entry) => [`${entry.project}|${entry.type}`, entry]));

    await Promise.all(
      [...unique].map(async ([key, entry]) => {
        let states = this.stateStyleCache.get(key);
        if (!states) {
          states = this.client
            .getWorkItemTypeStates(entry.project, entry.type)
            .then((values) => new Map(values.map((value) => [value.name, { category: value.category, color: value.color }])))
            .catch(() => new Map<string, StateStyle>());
          this.stateStyleCache.set(key, states);
        }
        for (const [state, style] of await states) {
          styles.set(`${key}|${state}`, style);
        }
      })
    );

    return styles;
  }

  /**
   * State category keyed by `<type>|<state>`, so a state name can be told apart
   * from the same word in another type.
   *
   * Per type rather than the one-call `workitemstatecolor` endpoint, which is
   * preview-only and refuses a GA api-version. A page links a handful of types,
   * each is cached for the session, and the two lookups run alongside the icon
   * fetch — so this is a second round trip, not a second wait.
   *
   * Best-effort, like the icons: without a category every item is treated as
   * open, which loses the grouping rather than emptying the list.
   */
  private async resolveStateCategories(typeNames: ReadonlySet<string>): Promise<ReadonlyMap<string, string>> {
    const categories = new Map<string, string>();

    await Promise.all(
      [...typeNames].map(async (typeName) => {
        let states = this.stateCategoryCache.get(typeName);
        if (!states) {
          states = this.client
            .getWorkItemTypeStates(this.projectName, typeName)
            .then((values) => new Map(values.map((value) => [value.name, value.category])))
            .catch(() => new Map<string, string>());
          this.stateCategoryCache.set(typeName, states);
        }
        for (const [state, category] of await states) {
          categories.set(stateKey(typeName, state), category);
        }
      })
    );

    return categories;
  }

  /** Inline SVG icon markup keyed by work item type name, best-effort. */
  private async resolveTypeIcons(typeNames: ReadonlySet<string>): Promise<ReadonlyMap<string, string>> {
    if (typeNames.size === 0) {
      return new Map();
    }

    const definitions = await this.getTypeIconDefinitions();
    const icons = new Map<string, string>();

    await Promise.all(
      [...typeNames].map(async (typeName) => {
        const definition = definitions.get(typeName);
        if (!definition) {
          return;
        }
        const svg = await this.getIconSvg(definition.icon, definition.color);
        if (svg) {
          icons.set(typeName, svg);
        }
      })
    );

    return icons;
  }

  /** Loads (once) each work item type's icon id and color. */
  private getTypeIconDefinitions(): Promise<ReadonlyMap<string, { icon: string; color: string }>> {
    if (!this.typeIconsPromise) {
      this.typeIconsPromise = this.client
        .getWorkItemTypes(this.projectName)
        .then(
          (types) =>
            new Map(
              types
                .filter((type) => type.icon?.id)
                .map((type) => [type.name, { icon: type.icon.id, color: normalizeIconColor(type.color) }])
            )
        )
        // Icons are decorative: without type metadata the title just has no icon.
        .catch(() => new Map<string, { icon: string; color: string }>());
    }

    return this.typeIconsPromise;
  }

  /** Fetches (once per icon+color) the inline SVG for a work item type icon. */
  private getIconSvg(icon: string, color: string): Promise<string | undefined> {
    const key = `${icon}|${color}`;
    let svg = this.iconSvgCache.get(key);
    if (!svg) {
      svg = this.client
        .getWorkItemIconSvg(icon, color)
        .then((value: unknown) => decodeSvg(value))
        .catch(() => undefined);
      this.iconSvgCache.set(key, svg);
    }
    return svg;
  }

  /** Reference names of the query's columns that hold rich HTML content. */
  private async resolveHtmlColumns(
    columns: readonly QueryTableColumn[]
  ): Promise<ReadonlySet<string>> {
    const fieldTypes = await this.getFieldTypes();
    const htmlColumns = new Set<string>();

    for (const column of columns) {
      const type = fieldTypes.get(column.referenceName);
      if (type === FieldType.Html || type === FieldType.History) {
        htmlColumns.add(column.referenceName);
      }
    }

    return htmlColumns;
  }

  /** Loads (once) a map of field reference name to its data type. */
  private getFieldTypes(): Promise<ReadonlyMap<string, FieldType>> {
    if (!this.fieldTypesPromise) {
      this.fieldTypesPromise = this.client
        .getFields(this.projectName)
        .then((fields) => new Map(fields.map((field) => [field.referenceName, field.type])))
        // Field metadata is best-effort: without it, values fall back to plain text.
        .catch(() => new Map<string, FieldType>());
    }

    return this.fieldTypesPromise;
  }
}

/** Distinct target ids from tree relations, in the query's pre-order sequence. */
function relationTargetIds(relations: readonly WorkItemLink[]): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();

  for (const relation of relations) {
    const id = relation.target?.id;
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }

  return ids;
}

/**
 * Rebuilds the parent/child hierarchy from a tree query's relations. Each link's
 * `source` is the parent (null for roots) and `target` the child; the relations
 * arrive in pre-order, so a parent is always seen before its children.
 */
function buildTreeRows(
  relations: readonly WorkItemLink[],
  rowsById: ReadonlyMap<number, QueryTableRow>
): QueryTableRow[] {
  const nodesById = new Map<number, MutableTreeRow>();
  const roots: MutableTreeRow[] = [];

  const ensureNode = (id: number): MutableTreeRow | undefined => {
    const existing = nodesById.get(id);
    if (existing) {
      return existing;
    }
    const base = rowsById.get(id);
    if (!base) {
      return undefined;
    }
    const node: MutableTreeRow = { id: base.id, values: base.values, children: [] };
    nodesById.set(id, node);
    return node;
  };

  for (const relation of relations) {
    const targetId = relation.target?.id;
    if (!targetId) {
      continue;
    }
    const node = ensureNode(targetId);
    if (!node) {
      continue;
    }

    const parent = relation.source?.id ? ensureNode(relation.source.id) : undefined;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

function queryRelationIds(relations: readonly { source?: { id: number }; target?: { id: number } }[] | undefined): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();

  for (const relation of relations ?? []) {
    for (const id of [relation.source?.id, relation.target?.id]) {
      if (!id || seen.has(id)) {
        continue;
      }

      seen.add(id);
      ids.push(id);
    }
  }

  return ids;
}

function normalizeColumns(columns: readonly WorkItemFieldReference[] | undefined): readonly QueryTableColumn[] {
  const source = columns && columns.length > 0
    ? columns.map((column) => ({ name: column.name, referenceName: column.referenceName }))
    : DEFAULT_COLUMNS;
  const normalized: QueryTableColumn[] = [];
  const seen = new Set<string>();

  for (const column of source) {
    if (seen.has(column.referenceName)) {
      continue;
    }

    seen.add(column.referenceName);
    normalized.push(column);
  }

  if (!seen.has("System.Id")) {
    normalized.unshift(DEFAULT_COLUMNS[0]);
  }

  return normalized;
}

function toQueryTableRow(workItem: WorkItem, columns: readonly QueryTableColumn[]): QueryTableRow {
  const values = new Map<string, string>();

  for (const column of columns) {
    values.set(column.referenceName, fieldValue(workItem, column.referenceName) ?? "");
  }

  // Keep the type available for the title icon even when it isn't a column.
  if (!values.has("System.WorkItemType")) {
    const type = fieldValue(workItem, "System.WorkItemType");
    if (type) {
      values.set("System.WorkItemType", type);
    }
  }

  return { id: workItem.id, values };
}

/** Azure DevOps returns colors as "RRGGBB" or "#RRGGBB"; the icon API wants no "#". */
function normalizeIconColor(color: string | undefined): string {
  return (color ?? "").replace(/^#/, "");
}

/**
 * The icon endpoint is served as image/svg+xml, which the REST client returns as
 * an ArrayBuffer; decode it (or pass through a string) to the raw SVG markup.
 */
function decodeSvg(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new TextDecoder().decode(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new TextDecoder().decode(value as ArrayBufferView);
  }
  return undefined;
}

function stateKey(typeName: string, state: string): string {
  return `${typeName}|${state}`;
}

function fieldValue(workItem: WorkItem, referenceName: string): string | undefined {
  if (referenceName === "System.Id") {
    return String(workItem.id);
  }

  return formatFieldValue(workItem.fields?.[referenceName]);
}

function formatFieldValue(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (value instanceof Date) {
    return value.toLocaleString();
  }

  if (typeof value === "object" && "displayName" in value) {
    const displayName = (value as { displayName?: unknown }).displayName;
    return typeof displayName === "string" ? displayName : undefined;
  }

  return String(value);
}
