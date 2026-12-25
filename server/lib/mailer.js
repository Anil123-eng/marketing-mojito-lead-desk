// In production this calls the email provider. Locally it writes to the outbox table,
// with a short delay to behave like a network call.
export function createMailer(db, { delayMs = 25 } = {}) {
  const insertOutbox = ({ to, subject, body, submissionId = null }) => {
    return db
      .prepare('INSERT INTO outbox (to_addr, subject, body, submission_id) VALUES (?, ?, ?, ?)')
      .run(to, subject, body, submissionId);
  };

  return {
    // Enqueue synchronously so callers can include the outbox insert in a DB transaction.
    enqueue(message) {
      return insertOutbox(message);
    },
    async send({ to, subject, body }) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      insertOutbox({ to, subject, body });
    },
  };
}
