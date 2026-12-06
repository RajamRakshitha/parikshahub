import { useEffect, useState } from 'react'
import './App.css'

type Centre = {
  centre_code?: string
  centre_name?: string
  district_name?: string
  capacity?: number
  occupied?: number
  available?: number
}

type Allocation = {
  status?: string
  centre_code?: string
  centre_name?: string
  district_name?: string
  shift_id?: string
  seat_number?: number
  district_preference_rank?: number
}

const districts = [
  'Hyderabad',
  'Warangal',
  'Karimnagar',
  'Nizamabad',
  'Khammam',
  'Nalgonda',
]

function App() {
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [dateOfBirth, setDateOfBirth] = useState('')
  const [preferences, setPreferences] = useState(['', '', ''])
  const [needsGroundFloor, setNeedsGroundFloor] = useState(false)
  const [needsScribe, setNeedsScribe] = useState(false)
  const [feeWaiver, setFeeWaiver] = useState(false)

  const [candidateId, setCandidateId] = useState('')
  const [allocation, setAllocation] = useState<Allocation | null>(null)
  const [centres, setCentres] = useState<Centre[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [allocationLoading, setAllocationLoading] = useState(false)

  useEffect(() => {
    fetch('/api/centres')
      .then(async (response) => {
        if (!response.ok) throw new Error('Centre information unavailable')
        return response.json()
      })
      .then((data) => {
        setCentres(Array.isArray(data) ? data : data.centres ?? [])
      })
      .catch(() => setCentres([]))
  }, [])

  function updatePreference(index: number, value: string) {
    setPreferences((previous) =>
      previous.map((item, i) => (i === index ? value : item)),
    )
  }

  async function submitApplication(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')
    setAllocation(null)

    if (preferences.some((item) => !item)) {
      setError('Please select all three district preferences.')
      return
    }

    if (new Set(preferences).size !== 3) {
      setError('Please choose three different districts.')
      return
    }

    setLoading(true)

    try {
      const response = await fetch('/api/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName,
          email,
          dateOfBirth,
          districtPreferences: preferences,
          needsGroundFloor,
          needsScribe,
          feeWaiver,
        }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || data.message || 'Application could not be submitted.')
      }

      const id =
  data.candidate?.id ||
  data.id ||
  data.candidate_id ||
  data.candidateId

      if (!id) {
        throw new Error('Application response did not include a candidate ID.')
      }

      setCandidateId(id)
      setMessage('Your application was submitted successfully.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setLoading(false)
    }
  }

  async function checkAllocation() {
    if (!candidateId) return

    setAllocationLoading(true)
    setError('')

    try {
      const response = await fetch(`/api/allocations/${candidateId}`)
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || data.message || 'Allocation is not available yet.')
      }

      setAllocation(data.allocation ?? data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not retrieve allocation.')
    } finally {
      setAllocationLoading(false)
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#">
          <span className="brand-mark">P</span>
          <span>Pariksha<span className="brand-light">Hub</span></span>
        </a>
        <span className="topbar-label">Recruitment Examination Portal</span>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <span className="eyebrow">SAPTAGIRI STATE RECRUITMENT BOARD</span>
            <h1>Your next opportunity<br />starts here.</h1>
            <p>
              Apply for the state recruitment examination, submit your
              preferences and track your examination centre allocation.
            </p>
            <div className="hero-points">
              <span>✓ Secure application</span>
              <span>✓ Preference-based allocation</span>
              <span>✓ Accessible examination support</span>
            </div>
          </div>
          <div className="hero-card">
            <span className="hero-card-icon">✦</span>
            <p className="hero-card-label">APPLICATION FEE</p>
            <h2>₹500</h2>
            <p className="hero-card-note">
              Full fee waiver available for eligible applicants.
            </p>
          </div>
        </section>

        <div className="content-grid">
          <section className="form-panel">
            <div className="section-heading">
              <div>
                <span className="eyebrow">GET STARTED</span>
                <h2>Candidate application</h2>
                <p>Enter your details and select three district preferences.</p>
              </div>
              <span className="step-label">APPLICATION 01</span>
            </div>

            <form onSubmit={submitApplication}>
              <div className="form-section">
                <h3>Personal information</h3>
                <div className="field-grid">
                  <label className="field full-width">
                    Full name
                    <input
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Enter your full name"
                      required
                    />
                  </label>

                  <label className="field">
                    Email address
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      required
                    />
                  </label>

                  <label className="field">
                    Date of birth
                    <input
                      type="date"
                      value={dateOfBirth}
                      onChange={(e) => setDateOfBirth(e.target.value)}
                      required
                    />
                  </label>
                </div>
              </div>

              <div className="form-section">
                <h3>Examination centre preferences</h3>
                <p className="section-help">
                  Select three different districts in your preferred order.
                </p>

                <div className="field-grid">
                  {preferences.map((preference, index) => (
                    <label className="field" key={index}>
                      Preference {index + 1}
                      <select
                        value={preference}
                        onChange={(e) => updatePreference(index, e.target.value)}
                        required
                      >
                        <option value="">Select a district</option>
                        {districts.map((district) => (
                          <option
                            key={district}
                            value={district}
                            disabled={preferences.some(
                              (item, i) => i !== index && item === district,
                            )}
                          >
                            {district}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </div>

              <div className="form-section">
                <h3>Accessibility and fee support</h3>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={needsGroundFloor}
                    onChange={(e) => setNeedsGroundFloor(e.target.checked)}
                  />
                  <span>
                    <strong>Ground-floor access required</strong>
                    <small>I need an examination centre with ground-floor access.</small>
                  </span>
                </label>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={needsScribe}
                    onChange={(e) => setNeedsScribe(e.target.checked)}
                  />
                  <span>
                    <strong>Scribe assistance required</strong>
                    <small>I require scribe support during the examination.</small>
                  </span>
                </label>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={feeWaiver}
                    onChange={(e) => setFeeWaiver(e.target.checked)}
                  />
                  <span>
                    <strong>Eligible for full application fee waiver</strong>
                    <small>Select only if you qualify under the applicable rules.</small>
                  </span>
                </label>
              </div>

              {error && <div className="alert error">{error}</div>}
              {message && <div className="alert success">{message}</div>}

              <button className="primary-button" type="submit" disabled={loading}>
                {loading ? 'Submitting application…' : 'Submit application'}
                <span>→</span>
              </button>
              <p className="form-footnote">
                Please review your information before submitting.
              </p>
            </form>

            {candidateId && (
              <div className="application-result">
                <span className="result-kicker">APPLICATION RECEIVED</span>
                <h3>Your candidate ID</h3>
                <code>{candidateId}</code>
                <p>Keep this ID to check your examination centre allocation.</p>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={checkAllocation}
                  disabled={allocationLoading}
                >
                  {allocationLoading ? 'Checking…' : 'Check my allocation'}
                </button>

                {allocation && (
                  <div className="allocation-card">
                    <span className="result-kicker">ALLOCATION STATUS</span>
                    <h3>{allocation.status || 'Status unavailable'}</h3>
                    {allocation.centre_name && <p>{allocation.centre_name}</p>}
                    {allocation.centre_code && <p>Centre code: {allocation.centre_code}</p>}
                    {allocation.district_name && <p>District: {allocation.district_name}</p>}
                    {allocation.shift_id && <p>Shift: {allocation.shift_id}</p>}
                    {allocation.seat_number !== undefined && (
                      <p>Seat number: {allocation.seat_number}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          <aside className="side-panel">
            <div className="info-card">
              <span className="eyebrow">CENTRE DIRECTORY</span>
              <h2>Examination centres</h2>
              <p className="side-description">
                Demo centre information from the allocation service.
              </p>

              {centres.length > 0 ? (
                <div className="centre-list">
                  {centres.map((centre, index) => (
                    <div className="centre-item" key={centre.centre_code || index}>
                      <div className="centre-icon">⌖</div>
                      <div>
                        <strong>{centre.centre_name || centre.centre_code}</strong>
                        <span>{centre.district_name || 'District information'}</span>
                        {centre.available !== undefined && (
                          <small>{centre.available} seats available</small>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="empty-note">
                  Centre directory will appear when the allocation service is available.
                </p>
              )}
            </div>

            <div className="help-card">
              <span className="help-icon">?</span>
              <h3>Need assistance?</h3>
              <p>Check your application details carefully. Your district preferences are considered in the order selected.</p>
            </div>

            <div className="status-card">
              <span className="status-dot" />
              <div>
                <strong>Local demonstration portal</strong>
                <span>Connected through the development server</span>
              </div>
            </div>
          </aside>
        </div>
      </main>

      <footer>
        <span>ParikshaHub · Recruitment Examination Management</span>
        <span>Demonstration application · Not an official government website</span>
      </footer>
    </div>
  )
}

export default App