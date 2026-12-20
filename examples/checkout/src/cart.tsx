import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-700.css'
import { createRoot } from 'react-dom/client'
import './cart.css'
import './menu.css'
import { Menu } from './Menu'

function CartItem() {
  return (
    <section className="item">
      <img src="/lamp.png" alt="Desk lamp" />
      <div>
        <strong>Desk lamp</strong>
        <p className="gift">Gift wrapping included</p>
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
    <a className="next" href="/delivery.html">
      Choose delivery
    </a>
  </main>,
)
