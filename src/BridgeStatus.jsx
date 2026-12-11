import { useState, useEffect } from 'react';
import PropTypes from 'prop-types';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Table, Badge, Alert, Form, Spinner, Dropdown, Button } from 'react-bootstrap';
import {
  API_ENDPOINTS, BRIDGE_CONTRACTS, PEGOUT_TABLE, PEGIN_TABLE, fetchBridgeTable,
} from './utils/bridgeStatus';
import { fetchOpenProposals, matchProposalsToRows } from './utils/bridgeStatusMsig';

const TABS = ['review', 'pegouts', 'pegins'];
const ZERO_HASH = /^0+$/;

// Known-stale mainnet peg-outs hidden from the review queue by default
// (dust/loan-liquidation leftovers and held compromised-key peg-outs that will
// never get an msig proposal).
const HIDDEN_REVIEW_PEGOUTS = new Set([
  'v.libre:220', 'v.libre:219', 'v.libre:218', 'v.libre:217', 'v.libre:216',
  'v.libre:215', 'v.libre:214', 'v.libre:213', 'v.libre:212', 'v.libre:211',
  'v.libre:210',
  'x.libre:298', 'x.libre:295', 'x.libre:287', 'x.libre:285', 'x.libre:283',
  't.libre:21',
]);

const rowHash = (row) => row.btc_hash || row.eth_tx_hash || row.tx_hash || '';

function HashCell({ hash = '', contract, network }) {
  if (!hash || ZERO_HASH.test(hash.replace(/^0x/i, ''))) return <span className="text-muted">—</span>;
  const short = `${hash.slice(0, 8)}…${hash.slice(-6)}`;
  if (network !== 'mainnet') return <code>{short}</code>;
  const href = contract === 't.libre'
    ? `https://etherscan.io/tx/${/^0x/i.test(hash) ? hash : `0x${hash}`}`
    : `https://mempool.space/tx/${hash}`;
  return <a href={href} target="_blank" rel="noopener noreferrer"><code>{short}</code></a>;
}

HashCell.propTypes = {
  hash: PropTypes.string,
  contract: PropTypes.string.isRequired,
  network: PropTypes.string.isRequired,
};

function MsigBadge({ match = null, loading = false }) {
  if (loading) return <Badge bg="light" text="dark">checking…</Badge>;
  if (!match) return <Badge bg="secondary">no proposal yet</Badge>;
  const { proposal, level } = match;
  return (
    <Link to="/multisig" className="text-decoration-none">
      <Badge bg={level === 'exact' ? 'success' : 'info'}>
        {proposal.proposalName} ({proposal.provided}/{proposal.provided + proposal.requested})
        {level === 'contract' ? ' ?' : ''}
      </Badge>
    </Link>
  );
}

MsigBadge.propTypes = {
  match: PropTypes.shape({
    proposal: PropTypes.shape({
      proposalName: PropTypes.string.isRequired,
      provided: PropTypes.number.isRequired,
      requested: PropTypes.number.isRequired,
    }).isRequired,
    level: PropTypes.oneOf(['exact', 'contract']).isRequired,
  }),
  loading: PropTypes.bool,
};

export default function BridgeStatus() {
  const { network: urlNetwork, tab: urlTab } = useParams();
  const navigate = useNavigate();
  const network = urlNetwork === 'testnet' ? 'testnet' : 'mainnet';
  const tab = TABS.includes(urlTab) ? urlTab : 'review';

  const [pegouts, setPegouts] = useState({ rows: [], errors: {} });
  const [pegins, setPegins] = useState({ rows: [], errors: {} });
  const [msigMatches, setMsigMatches] = useState(new Map());
  const [msigLoading, setMsigLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [contractFilter, setContractFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showHidden, setShowHidden] = useState(false);

  useEffect(() => {
    // Guard against a superseded run (network switched mid-flight) writing
    // another network's data into state after this effect is cleaned up.
    let stale = false;

    const load = async () => {
      setLoading(true);
      const endpoint = API_ENDPOINTS[network];
      const [outs, ins] = await Promise.all([
        fetchBridgeTable(endpoint, PEGOUT_TABLE),
        fetchBridgeTable(endpoint, PEGIN_TABLE),
      ]);
      if (stale) return;
      setPegouts(outs);
      setPegins(ins);
      // Reset stale msig state from the previous network — row keys
      // (contract:id) collide across networks, so leftover matches could
      // transiently show the wrong network's proposal badges.
      setMsigMatches(new Map());
      setLoading(false);
      // Msig matching is best-effort and slower; never blocks row rendering.
      const reviewRows = outs.rows.filter((r) => r.scope === 'review');
      if (reviewRows.length > 0) {
        setMsigLoading(true);
        try {
          const proposals = await fetchOpenProposals(endpoint);
          if (stale) return;
          setMsigMatches(matchProposalsToRows(proposals, reviewRows));
          setMsigLoading(false);
        } catch {
          if (!stale) {
            setMsigMatches(new Map());
            setMsigLoading(false);
          }
        }
      } else if (!stale) {
        setMsigLoading(false);
      }
    };

    load();
    return () => { stale = true; };
  }, [network]);
  useEffect(() => { navigate(`/bridge-status/${network}/${tab}`, { replace: true }); }, [network, tab, navigate]);

  const allReviewRows = pegouts.rows
    .filter((r) => r.scope === 'review')
    .sort((a, b) => a.contract.localeCompare(b.contract) || b.id - a.id);
  const isHiddenRow = (r) => network === 'mainnet' && HIDDEN_REVIEW_PEGOUTS.has(`${r.contract}:${r.id}`);
  const hiddenCount = allReviewRows.filter(isHiddenRow).length;
  const reviewRows = showHidden ? allReviewRows : allReviewRows.filter((r) => !isHiddenRow(r));
  const filterRows = (rows) => rows
    .filter((r) => contractFilter === 'all' || r.contract === contractFilter)
    .filter((r) => statusFilter === 'all' || r.scope === statusFilter)
    .sort((a, b) => b.id - a.id);

  const activeErrors = tab === 'pegins' ? pegins.errors : pegouts.errors;

  const TAB_TITLES = { review: 'Review Queue', pegouts: 'Peg-outs', pegins: 'Peg-ins' };
  const reviewCountBadge = (
    <Badge bg={reviewRows.length > 0 ? 'warning' : 'secondary'} text={reviewRows.length > 0 ? 'dark' : undefined}>
      {reviewRows.length}
    </Badge>
  );

  return (
    <div className="container-fluid">
      <div className="row">
        <div className="col-12 py-4">
          <h2 className="mb-4">Bridge Status</h2>

          <div style={{ maxWidth: '300px' }} className="mb-4">
            <label className="form-label">Network</label>
            <Form.Select
              value={network}
              onChange={(e) => navigate(`/bridge-status/${e.target.value}/${tab}`)}
            >
              <option value="mainnet">Mainnet</option>
              <option value="testnet">Testnet</option>
            </Form.Select>
          </div>

          {Object.entries(activeErrors).map(([contract, message]) => (
            <Alert key={contract} variant="danger" className="py-2">
              {contract}: {message}
            </Alert>
          ))}

          <div className="card">
            <div className="card-header bg-primary text-white d-flex justify-content-between align-items-center">
              <h5 className="mb-0">
                {TAB_TITLES[tab]}{tab === 'review' && <> {reviewCountBadge}</>}
              </h5>
              <div>
                <Dropdown className="d-inline-block">
                  <Dropdown.Toggle variant="primary" id="tab-selector">
                    {TAB_TITLES[tab]}
                  </Dropdown.Toggle>
                  <Dropdown.Menu>
                    <Dropdown.Item
                      active={tab === 'review'}
                      onClick={() => navigate(`/bridge-status/${network}/review`)}
                    >
                      Review {reviewCountBadge}
                    </Dropdown.Item>
                    <Dropdown.Item
                      active={tab === 'pegouts'}
                      onClick={() => navigate(`/bridge-status/${network}/pegouts`)}
                    >
                      Peg-outs
                    </Dropdown.Item>
                    <Dropdown.Item
                      active={tab === 'pegins'}
                      onClick={() => navigate(`/bridge-status/${network}/pegins`)}
                    >
                      Peg-ins
                    </Dropdown.Item>
                  </Dropdown.Menu>
                </Dropdown>
              </div>
            </div>
            <div className="card-body">
      {loading ? (
        <div className="text-center my-5">
          <Spinner animation="border" role="status">
            <span className="visually-hidden">Loading...</span>
          </Spinner>
        </div>
      ) : tab === 'review' ? (
        <>
          <p className="text-muted">
            Peg-outs awaiting multisig approval. Verify each is legitimate, then approve via{' '}
            <Link to="/multisig">Multisig</Link>.
          </p>
          {hiddenCount > 0 && (
            <Button
              variant="outline-secondary"
              size="sm"
              className="mb-3"
              onClick={() => setShowHidden((v) => !v)}
            >
              {showHidden ? `Hide ${hiddenCount} hidden` : `Show ${hiddenCount} hidden ones`}
            </Button>
          )}
          <Table striped bordered hover responsive size="sm">
            <thead>
              <tr>
                <th>Contract</th><th>ID</th><th>From</th><th>To</th><th>Quantity</th><th>Msig proposal</th>
              </tr>
            </thead>
            <tbody>
              {reviewRows.map((row) => (
                <tr key={`${row.contract}:${row.id}`}
                  className={isHiddenRow(row) ? 'table-secondary' : 'table-warning'}>
                  <td>{row.contract}</td>
                  <td>{row.id}</td>
                  <td>{row.from}</td>
                  <td><code>{row.to}</code></td>
                  <td>{row.quantity}</td>
                  <td><MsigBadge match={msigMatches.get(`${row.contract}:${row.id}`)} loading={msigLoading} /></td>
                </tr>
              ))}
              {reviewRows.length === 0 && (
                <tr><td colSpan={6} className="text-center text-muted">Nothing awaiting review</td></tr>
              )}
            </tbody>
          </Table>
        </>
      ) : (
        <>
          <div className="d-flex gap-2 mb-3">
            <Form.Select style={{ width: 'auto' }} value={contractFilter}
              onChange={(e) => setContractFilter(e.target.value)}>
              <option value="all">All contracts</option>
              {BRIDGE_CONTRACTS.map((c) => <option key={c} value={c}>{c}</option>)}
            </Form.Select>
            {tab === 'pegouts' && (
              <Form.Select style={{ width: 'auto' }} value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">All statuses</option>
                <option value="review">review</option>
                <option value="completed">completed</option>
                <option value="canceled">canceled</option>
              </Form.Select>
            )}
          </div>
          <Table striped bordered hover responsive size="sm">
            <thead>
              <tr>
                <th>Contract</th><th>Status</th><th>ID</th>
                {tab === 'pegouts' && <th>From</th>}
                <th>To</th><th>Quantity</th><th>Net</th><th>Hash</th>
              </tr>
            </thead>
            <tbody>
              {filterRows(tab === 'pegouts' ? pegouts.rows : pegins.rows).map((row) => (
                <tr key={`${row.contract}:${row.scope}:${row.id}`}
                  className={row.scope === 'review' ? 'table-warning' : undefined}>
                  <td>{row.contract}</td>
                  <td>
                    <Badge bg={{ review: 'warning', completed: 'success', canceled: 'secondary', confirmed: 'success' }[row.scope] || 'light'}
                      text={row.scope === 'review' ? 'dark' : undefined}>
                      {row.scope}
                    </Badge>
                  </td>
                  <td>{row.id}</td>
                  {tab === 'pegouts' && <td>{row.from}</td>}
                  <td><code>{row.to}</code></td>
                  <td>{row.quantity}</td>
                  <td>{row.net_amount}</td>
                  <td><HashCell hash={rowHash(row)} contract={row.contract} network={network} /></td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
