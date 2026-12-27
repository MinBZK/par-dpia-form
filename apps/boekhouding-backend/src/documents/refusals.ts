/**
 * Why a browser cannot go on with a document as it asked. It is a word for a
 * program, so a browser that knows it keeps working when the text changes.
 */
export type RefusalReason =
  /** The browser and the stored document do not come from the same beginning. */
  | 'lineage'
  /** The browser was built for another layout of the document. */
  | 'reload'
  /** There is no document for this assessment, only the ordinary save. */
  | 'document-unavailable'
  /** The browser goes on from something of another page that is not stored, or not yet. */
  | 'ahead'
  /** The user may not write in this assessment, or not any more. */
  | 'forbidden'
  /** The browser writes under the client id of someone else, or of someone who is gone. */
  | 'client-id'
  /** The document does not take what the browser sent. */
  | 'update-refused'
  /** The assessment would become larger than an ordinary save can hold. */
  | 'too-large'

/** Ends the transaction it is thrown in, so nothing of the request is stored. */
export class DocumentRefusal extends Error {
  constructor(
    readonly reason: RefusalReason,
    /** Which check it did not pass, for the log. Never anything out of the document. */
    readonly check?: string,
  ) {
    super(reason)
    this.name = 'DocumentRefusal'
  }
}
