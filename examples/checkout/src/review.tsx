import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-700.css'
import { css, Global } from '@emotion/react'
import styled from '@emotion/styled'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Menu } from './Menu'

const Panel = styled.main({
  maxWidth: 640,
  margin: '56px auto',
  padding: 'var(--pad)',
  paddingTop: 12,
  background: '#fff',
  border: '1px solid #cfe3d6',
  borderRadius: 16,
})
const Row = styled.p<{ strong?: boolean }>`
  display: flex;
  justify-content: space-between;
  margin: 0;
  padding: 14px 4px;
  border-bottom: 1px dashed #b6cfbf;
  font-weight: ${(p) => (p.strong ? 700 : 400)};
`
const ReceiptMenu = styled(Menu)`
  position: relative;
  margin-top: 24px;
  button { font: inherit; padding: 10px 16px; border: 1px solid #2f7d4f; border-radius: 8px; background: #fff; color: #1d5a37; }
  button:hover { background: #e4f3ea; }
  [role='menu'] { position: absolute; top: calc(100% + 6px); display: grid; padding: 6px; background: #fff; border-radius: 10px; box-shadow: 0 8px 24px rgb(10 60 30 / 0.25); }
`
const global = css`
  :root { --pad: 32px; }
  body { margin: 0; background: #eef6f1; font-family: 'Inter', sans-serif; color: #16301f; }
`

function Review() {
  const [polls, setPolls] = useState(0)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      await fetch('/api/status')
      setPolls((count) => count + 1)
      timer = setTimeout(poll, 100)
    }
    void poll()
    return () => clearTimeout(timer)
  }, [])
  // Each poll changes an attribute, so neither the network nor the DOM ever goes quiet.
  return (
    <Panel data-polls={polls}>
      <h1>Review order</h1>
      <Row>Desk lamp <span>49.00 €</span></Row>
      <Row>Express delivery <span>9.90 €</span></Row>
      <Row strong>Total <span>58.90 €</span></Row>
      <ReceiptMenu label="Receipt" items={['Send by email', 'Download PDF']} />
    </Panel>
  )
}

createRoot(document.getElementById('root')!).render(
  <>
    <Global styles={global} />
    <Review />
  </>,
)
