import { currentWorkspaceEnv } from "@/modules/workspace";
import {
  type AgentImage,
  readPathImage as readSharedPathImage,
} from "@/shared/host-rpc";

export {
  addPathAttachments,
  attachmentName,
  base64ImageSrc,
  bytesToBase64,
  createThumbnailBase64,
  draftHasPayload,
  EMPTY_DRAFT,
  isImagePath,
  type PiDraft,
  type PiPathAttachment,
  type PiSkill,
  prepareAgentImageFromBytes,
  prepareAgentImageFromFile,
  splitUserAttachmentText,
  withAttachmentPrompt,
} from "@/shared/host-rpc";

/** 把本地图片读成原生 image part（默认使用当前工作区环境）。 */
export async function readPathImage(path: string): Promise<AgentImage> {
  return readSharedPathImage(path, currentWorkspaceEnv());
}
