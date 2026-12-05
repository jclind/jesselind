import styles from './BackButton.module.scss'

// A plain link to the page above this one. Callers pass the parent path
// because most of these pages render with no client JS, so nothing can work
// it out from the address at click time, and a relative '../' lands one level
// too high on a URL without its trailing slash.
const BackButton = ({ href }: { href: string }) => {
  return (
    <a href={href} className='notes-back-btn'>
      ../
    </a>
  )
}

export default BackButton
