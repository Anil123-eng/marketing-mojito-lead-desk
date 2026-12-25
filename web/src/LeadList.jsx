import { useEffect, useState } from 'react';
import { api, formatIST } from './api.js';

export default function LeadList({ onOpen }) {
  const [leads, setLeads] = useState(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState([null]);
  const pageSize = 50;
  const cursor = cursors[page];

  useEffect(() => {
    setLeads(null);
    setError('');
    const query = new URLSearchParams({ limit: String(pageSize) });
    if (cursor) {
      query.set('before_created_at', cursor.created_at);
      query.set('before_id', String(cursor.id));
    }
    api(`/leads?${query}`).then(setLeads).catch((e) => setError(e.message));
  }, [cursor]);

  if (error) return <p className="error">{error}</p>;
  if (!leads) return <p>Loading leads...</p>;

  const hasNext = leads.length > pageSize;
  const visibleLeads = leads.slice(0, pageSize);

  function nextPage() {
    const last = visibleLeads[visibleLeads.length - 1];
    if (!last || !hasNext) return;
    setCursors((current) => [...current.slice(0, page + 1), { created_at: last.created_at, id: last.id }]);
    setPage(page + 1);
  }

  function previousPage() {
    if (page > 0) setPage(page - 1);
  }

  return (
    <section>
      <h1>Leads</h1>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Team</th>
            <th>Owner</th>
            <th>Notes</th>
            <th>Received</th>
          </tr>
        </thead>
        <tbody>
          {visibleLeads.map((lead) => (
            <tr key={lead.id} onClick={() => onOpen(lead.id)}>
              <td>{lead.name}</td>
              <td>{lead.team}</td>
              <td>{lead.owner_name ?? 'Unassigned'}</td>
              <td>{lead.notes_count}</td>
              <td>{formatIST(lead.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="pagination">
        <button onClick={previousPage} disabled={page === 0}>Previous</button>
        <span>Page {page + 1}</span>
        <button onClick={nextPage} disabled={!hasNext}>Next</button>
      </div>
    </section>
  );
}
