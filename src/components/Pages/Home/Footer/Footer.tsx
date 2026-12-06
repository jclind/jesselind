import { useEffect, useRef } from 'react'
import styles from './Footer.module.scss'
import scssVars from '../../../../styles/_exports.module.scss'
import { MoveUp } from 'lucide-react'

const Footer = () => {
  const footerRef = useRef<HTMLDivElement>(null)
  const bgImageRef = useRef<HTMLDivElement>(null)

  const handleScrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  useEffect(() => {
    // On touch screens Footer.module.scss moves the image from a scroll
    // timeline, which can't lag the scroll the way this listener does. The
    // listener stays attached and steps aside while that holds, because a
    // tablet that gains a mouse stops matching (hover: none) mid-visit.
    const touch = window.matchMedia('(hover: none)')
    const timeline = CSS.supports('animation-timeline: view()')

    const handleScroll = () => {
      const footer = footerRef.current
      const bg = bgImageRef.current
      if (!footer || !bg) return
      if (timeline && touch.matches) {
        bg.style.transform = ''
        return
      }

      const rect = footer.getBoundingClientRect()
      const viewportHeight = window.innerHeight

      // How much of the footer is visible
      const visibleTop = Math.max(0, 0 - rect.top)
      const visibleBottom = Math.min(rect.height, viewportHeight - rect.top)
      const visibleHeight = Math.max(0, visibleBottom - visibleTop)

      const viewportWidth = window.innerWidth

      // Center of visible area relative to the footer
      const visibleHeightMod =
        viewportWidth <= Number(scssVars.breakpointSM.replace(/\D/g, ''))
          ? visibleHeight * 0.8
          : visibleHeight
      const centerY = visibleTop + visibleHeightMod / 2

      // Move image so its center lines up with centerY
      bg.style.transform = `translate(-50%, ${centerY - rect.height / 2}px)`
    }

    window.addEventListener('scroll', handleScroll)
    window.addEventListener('resize', handleScroll)
    touch.addEventListener('change', handleScroll)
    handleScroll() // run on mount

    return () => {
      window.removeEventListener('scroll', handleScroll)
      window.removeEventListener('resize', handleScroll)
      touch.removeEventListener('change', handleScroll)
    }
  }, [])

  return (
    <div className={styles.Footer} ref={footerRef}>
      <div className={styles.top_line}></div>
      <div className={styles.content}>
        <div className={styles.background_image} ref={bgImageRef}>
          <picture>
            <source
              media={`(max-width: ${scssVars.breakpointSM})`}
              srcSet='/images/home_footer_mobile.webp'
              width={1119}
              height={1542}
            />
            <source
              media={`(min-width: ${scssVars.breakpointSM})`}
              srcSet='/images/home_footer_large.webp'
              width={4570}
              height={4096}
            />
            <img
              src='/images/home_footer_large.webp'
              alt=''
              loading='lazy'
              width={4570}
              height={4096}
            />
          </picture>
        </div>
        <div className={styles.box_top}></div>
        <div className={styles.box_bottom}></div>
        <div className={styles.top}>
          <button className={styles.return_to_top} onClick={handleScrollToTop}>
            <span>return to top</span>
            <MoveUp size={16} strokeWidth={1.5} />
          </button>
        </div>
        <div className={styles.bottom}>
          <div className={styles.left}>
            <a href='/files/notes/mirai'>
              <div className={styles.logo}>
                <img
                  src='/images/jesselind_kanji_logo.webp'
                  alt='Jesse Lind Logo'
                  draggable='false'
                  loading='lazy'
                  width={664}
                  height={587}
                />
              </div>
            </a>
          </div>
          <div className={styles.right}>
            <div className={styles.links}>
              <a href='/files/legal/privacy-policy'>privacy</a> |{' '}
              <a href='/files/legal/terms-of-service'>terms</a>
            </div>
            <p
              className={styles.copyright}
            >{`©2021 - ${new Date().getUTCFullYear()} all rights reserved`}</p>
          </div>
        </div>
      </div>
    </div>
  )
}

export default Footer
