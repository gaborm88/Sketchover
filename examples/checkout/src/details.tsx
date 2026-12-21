import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-700.css'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import styled, { createGlobalStyle } from 'styled-components'
import { Button, TextField } from '@example/ui'

const GlobalStyle = createGlobalStyle`
  :root { --pad: 28px; }
  body { margin: 0; background: #faf7f2; font-family: 'Inter', sans-serif; color: #2d2620; }
`
const Card = styled.main`
  max-width: 560px;
  margin: 48px auto;
  padding: var(--pad);
  padding-left: 48px;
  background: #fff;
  border-radius: 14px;
  box-shadow: 0 2px 14px rgb(80 50 10 / 0.15);
`
const Field = styled.label`
  display: grid;
  gap: 6px;
  margin: 18px 0;
  font-weight: 700;
  input, select { font: 400 16px 'Inter', sans-serif; padding: 11px; border: 1px solid #cbbfae; border-radius: 8px; background: #fff; }
  input:focus { outline: 3px solid #f2c48d; border-color: #b56a12; }
`

function DetailsForm() {
  const [name, setName] = useState('')
  return (
    <Card>
      <GlobalStyle />
      <h1>Your details</h1>
      <form action="/review.html">
        <TextField label="Full name" name="name" value={name} onChange={setName} placeholder="As on your ID" />
        {name && <p data-testid="greeting">Deliver to {name}</p>}
        <Field>
          Country
          <select name="country" defaultValue="Finland">
            <option>Finland</option>
            <option>Hungary</option>
            <option>Sweden</option>
          </select>
        </Field>
        <Button type="submit" wide>Review order</Button>
      </form>
    </Card>
  )
}

createRoot(document.getElementById('root')!).render(<DetailsForm />)
