import type { AgentTurnCompaction } from "./types"

/** The code of a sealed message refused because nothing on its way could seal the turn. */
export const SEALED_TURN_UNSUPPORTED = "SEALED_TURN_UNSUPPORTED"

export class AgentTaskTurnError extends Error {
  readonly code: string | undefined
  /** The compactions of a turn the box closed with an error; empty when it reported none. */
  readonly compactions: readonly AgentTurnCompaction[]

  constructor(message: string, code?: string, compactions: readonly AgentTurnCompaction[] = []) {
    super(message)
    this.name = "AgentTaskTurnError"
    this.code = code
    this.compactions = compactions
  }
}
