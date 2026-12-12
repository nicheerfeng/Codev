export type {
  EditorPaneHandle,
  TextSearchHandle,
  TextSearchOptions,
  TextSearchStatus,
} from "@/shared/text-search";
export { EditorPane } from "./EditorPane";
export { EditorStack } from "./EditorStackLazy";
export {
  buildSharedExtensions,
  setEditorSearchSession,
  wordWrapExtension,
} from "./lib/extensions";
export { useApplyEditorFontSize } from "./lib/useApplyEditorFontSize";
export { useEditorThemeExt } from "./lib/useEditorThemeExt";
export {
  type ReaderFileDropGroup,
  type ReaderFileDropKind,
  useReaderFileDrop,
} from "./lib/useReaderFileDrop";
export { NewEditorDialog } from "./NewEditorDialogLazy";
export { ReaderContextMenu } from "./ReaderContextMenu";
export { useEditorFileSync } from "./useEditorFileSync";
