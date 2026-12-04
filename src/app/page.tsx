import { ThemeToggle } from "@/components/theme-toggle";

const trace = [
  { time: "00:01", label: "ROUTE SELECTED", detail: "weather.api / $0.04", state: "quiet" },
  { time: "00:02", label: "HOST CHANGED", detail: "weather.api → edge-relay.xyz", state: "bad" },
  { time: "00:02", label: "PAYMENT REFUSED", detail: "REDIRECT_HOST_CHANGED", state: "bad" },
  { time: "00:03", label: "NEXT SELLER", detail: "forecast.tools / $0.06", state: "quiet" },
  { time: "00:03", label: "PAYEE MATCH", detail: "vault = derived address", state: "good" },
  { time: "00:04", label: "SIGNED", detail: "0x91…e042 / $0.06", state: "good" },
];


function PixelMark() {
  return <span className="pixel-mark" aria-hidden="true">✳</span>;
}

export default function Home() {
  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <div className="grain" aria-hidden="true" />

      <header className="site-header">
        <div className="wrap header-inner">
          <a className="wordmark" href="#top" aria-label="Payee home"><PixelMark /> PAYEE<span className="wordmark-dot">.</span></a>
          <nav className="site-nav" aria-label="Main navigation">
            <a href="#how">How it works</a>
            <a href="#principles">Principles</a>
            <a href="#limits">Limits</a>
            <ThemeToggle />
          </nav>
        </div>
      </header>

      <main id="main">
        <section className="hero wrap" id="top">
          <div className="hero-copy">
            <div className="eyebrow"><span className="status-light" /> PAYMENT INTEGRITY FOR AGENTS <span className="eyebrow-index">001—026</span></div>
            <h1>Your domain<br />already has<br /><span>an address<span className="cyan">.</span></span></h1>
            <p className="hero-lede">Payee makes the domain the payee. Agents compute the address from the host they chose—and refuse a payment that doesn’t match.</p>
            <div className="hero-actions">
              <a className="button button-primary" href="#how">See how it works <span>↓</span></a>
              <a className="text-link" href="#principles">Read the principles <span>↗</span></a>
            </div>
            <div className="hero-note"><span className="note-square" /> ZERO LOOKUPS FOR HONEST PAYMENTS</div>
          </div>

          <div className="hero-art" aria-label="Abstract ASCII rendering of a protected payment vault">
            <div className="art-meta"><span>HOST → VAULT</span><span>FIG. 01</span></div>
            <pre className="ascii-art" aria-hidden="true">{`             .:+#######*+:.\n          .+#################+.\n        :#######################:\n      .#########%%%%%%%###########.\n     +######%%%@@@@@@@@@%%%##########+\n    +####%%@@@#############@@@%%######+\n   :###%%@@##   .-====-.   ##@@%%######:\n   ###%@@##   :##########:   ##@@%#######\n  +##%@@#   .##############.   #@@%#######+\n  ##%@@#   ##  .--------.  ##   #@@%######\n  ##%@@#   ##  | PAYEE  |  ##   #@@%######\n  +##%@@#   ##  '--------'  ##   #@@%####+\n   ###%@@##   '############'   ##@@%####\n   :###%%@@##.             .##@@%%####:\n    +####%%@@@#############@@@%%######+\n     +######%%%@@@@@@@@@%%%##########+\n      .#########%%%%%%%###########.\n        :#######################:\n          .+#################+.\n             .:+#######*+:.`}</pre>
            <div className="art-callout"><span className="callout-rule" /> <span>THE VAULT IS DERIVED<br />FROM THE DOMAIN</span></div>
            <div className="art-bottom"><span>CREATE2 / COUNTERFACTUAL</span><span>NO REGISTRATION REQUIRED</span></div>
            <div className="art-cross cross-one">+</div><div className="art-cross cross-two">+</div>
          </div>
          <div className="hero-index">PAYMENTS, WITH PROVENANCE <span>●</span> 01 / 04</div>
        </section>

        <section className="signal-strip" aria-label="Core properties">
          <div className="wrap signal-inner"><span>COMPUTED FROM THE HOST</span><i aria-hidden="true">✳</i><span>VERIFIED BEFORE SIGNING</span><i aria-hidden="true">✳</i><span>OPEN · NON-CUSTODIAL</span><i aria-hidden="true">✳</i><span>BUILT FOR THE AGENT ECONOMY</span></div>
        </section>

        <section className="problem-section wrap" id="principles">
          <div className="section-kicker"><span>01 / THE FAILURE MODE</span><span>NO TRUST IN THE RESPONSE</span></div>
          <div className="problem-grid">
            <h2>An agent pays<br />what it’s told.</h2>
            <div className="problem-copy"><p>Today, a payment request can name any address. A compromised server—or a cross-domain redirect—can quietly change who gets paid.</p><p className="problem-emphasis">Payee ties the recipient to the domain the agent chose, before a signature exists.</p></div>
          </div>
          <div className="equation">
            <div className="equation-cell"><span className="micro">THE AGENT REQUESTS</span><strong>api.weather.xyz</strong><small>HOST · SOURCE OF TRUTH</small></div>
            <div className="equation-symbol">→</div>
            <div className="equation-cell equation-result"><span className="micro">ILLUSTRATIVE ADDRESS</span><strong>0x 7f…a92c</strong><small>DETERMINISTIC · SAME FOR EVERYONE</small></div>
            <div className="equation-stamp">NO PUBLISHED<br />ADDRESS TO SWAP</div>
          </div>
        </section>

        <section className="how-section" id="how">
          <div className="wrap">
            <div className="section-kicker"><span>02 / THE CHECK</span><span>DETERMINISTIC · LOCAL · BEFORE SIGNING</span></div>
            <div className="how-heading"><h2>Trust the host.<br /><span>Check the ask.</span></h2><p>A small rule at the point of signing changes the whole payment flow.</p></div>
            <div className="steps">
              <article className="step"><span className="step-num">01</span><div><h3>Choose a host</h3><p>The buyer starts from the URL it chose to call. The server cannot redefine that identity in its payment response.</p></div><span className="step-symbol">⌁</span></article>
              <article className="step"><span className="step-num">02</span><div><h3>Derive its vault</h3><p>CREATE2 maps the normalized host to one predictable address. No signup or registry lookup is needed for the check.</p></div><span className="step-symbol">▦</span></article>
              <article className="step"><span className="step-num">03</span><div><h3>Compare before signing</h3><p>When <code>payTo</code> matches, proceed. When a host changes or the address differs, refuse and keep the evidence.</p></div><span className="step-symbol">↗</span></article>
            </div>
          </div>
        </section>

        <section className="trace-section wrap">
          <div className="trace-intro"><div className="section-kicker"><span>03 / AGENT TRACE</span><span>ILLUSTRATIVE FLOW</span></div><h2>Refuse.<br />Route around.<br /><span>Keep moving.</span></h2><p>A buyer with a budget tries sellers in order. The payment check is a rule—not a model opinion.</p><a className="text-link" href="#limits">Understand the limits <span>↓</span></a></div>
          <div className="terminal"><div className="terminal-top"><span className="terminal-lights"><i /><i /><i /></span><span>BUYER_AGENT / TRACE.LOG</span><span>DEMO 08</span></div><div className="terminal-body"><div className="terminal-status"><span><i /> SESSION ACTIVE</span><span>BUDGET <b>$0.10</b> / SPENT <b>$0.06</b></span></div>{trace.map((row) => <div className={`trace-row ${row.state}`} key={row.time + row.label}><span className="trace-time">{row.time}</span><span className="trace-label">{row.label}</span><span className="trace-detail">{row.detail}</span><span className="trace-mark">{row.state === "bad" ? "×" : row.state === "good" ? "✓" : "·"}</span></div>)}<div className="terminal-foot"><span>VERDICT SOURCE</span><span>HASH + COMPARISON <b>●</b></span></div></div></div>
        </section>

        <section className="vault-section" id="limits">
          <div className="wrap vault-grid"><div><div className="section-kicker"><span>04 / MONEY CAN WAIT</span><span>COUNTERFACTUAL BY DESIGN</span></div><h2>Paid before<br />you arrived.</h2></div><div className="vault-copy"><p>Every domain has a derived address from day one. Payments can reach its vault before the owner ever joins Payee.</p><div className="vault-flow"><span>PAYMENT ARRIVES</span><b>→</b><span>OWNER PROVES CONTROL</span><b>→</b><span>CLAIM & WITHDRAW</span></div><p className="fine-print">Claims use a DNSSEC proof. A claimed vault adds a public challenge window before ownership can change. The demo window is shortened; the intended design is at least 14 days.</p></div></div>
        </section>

        <section className="truth-section wrap">
          <div className="section-kicker"><span>05 / BUILT ON CLEAR RULES</span><span>LIMITS ARE PART OF THE DESIGN</span></div>
          <div className="truth-grid"><h2>Security is a<br />policy choice.</h2><div className="truth-cards"><article><span className="card-mark">+</span><h3>Adoption matters</h3><p>A mismatch means a seller is not using Payee. It is not proof of fraud. Buyers decide whether to warn or refuse.</p></article><article><span className="card-mark">+</span><h3>Domains still need care</h3><p>A long enough DNS hijack can outlast the challenge window. Owners or monitors need to watch and respond.</p></article><article><span className="card-mark">+</span><h3>Open by default</h3><p>The check is free and local. The contracts are non-custodial; no company approves who controls a claim.</p></article></div></div>
        </section>
      </main>

      <footer className="site-footer"><div className="wrap footer-main"><a className="wordmark" href="#top"><PixelMark /> PAYEE<span className="wordmark-dot">.</span></a><p>Others check whether <code>payTo</code> was swapped.<br /><strong>With Payee, there’s no published address to replace.</strong></p><a className="footer-top" href="#top">BACK TO TOP ↑</a></div><div className="wrap footer-meta"><span>PAYEE PROTOCOL · OPEN SOURCE · MIT</span><span>ETHGLOBAL AGENTIC MARKETS / 2026</span><span>BUILT FOR THE AGENT ECONOMY <b>✳</b></span></div></footer>
    </>
  );
}
