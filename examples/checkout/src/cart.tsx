import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-700.css'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import './cart.css'
import './menu.css'
import { Menu } from './Menu'

/** Opens on hover, in a portal at the end of the body, like most tooltip libraries do. */
function Info({ label, text }: { label: string; text: string }) {
  const [box, setBox] = useState<DOMRect | null>(null)
  return (
    <>
      <button type="button" className="info" aria-label={label} onMouseEnter={(event) => setBox(event.currentTarget.getBoundingClientRect())} onMouseLeave={() => setBox(null)}>
        ?
      </button>
      {box &&
        createPortal(
          <div role="tooltip" className="tooltip" style={{ left: box.left, top: box.bottom + 6 }}>
            {text}
          </div>,
          document.body,
        )}
    </>
  )
}

function CartItem() {
  return (
    <section className="item">
      <img src="/lamp.png" alt="Desk lamp" />
      <div>
        <strong>Desk lamp</strong>
        <p className="gift">
          Gift wrapping included <Info label="About gift wrapping" text="Wrapped in recycled paper, with a card." />
        </p>
      </div>
      <Menu className="menu" label="Options" items={['Save for later', 'Change colour', 'Remove']} />
    </section>
  )
}

createRoot(document.getElementById('root')!).render(
  <main>
    <h1>Your cart</h1>
    <CartItem />
    <div className="notes" tabIndex={0}>
      {['Ships in two days.', 'Free returns for 30 days.', 'Two year warranty.', 'Bulb not included.', 'Made in Finland.'].map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
    <div className="coupon">
      <input aria-label="Coupon code" placeholder="Coupon code" />
      <button type="button" className="apply">
        Apply
      </button>
    </div>
    <a className="next" href="/delivery.html">
      Choose delivery
    </a>
  </main>,
)
