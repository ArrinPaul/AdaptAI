# Bug list

Every feature was tested on its own, in a real browser or with scripts, on 24 and 25 December 2026. A bug is listed only after it was seen twice. The testers read the code before it was fixed, so file and line numbers are from version 1.7.0.

**Round 1 found 161 bugs: 33 high, 72 medium and 56 low.** They are listed below by feature, and are fixed in version 1.8.0, except for those under "Still open".

**Rounds 2 and 3 tested the fixes** and found bugs that were not fully fixed, and new ones that the fixes had caused. The serious ones are fixed too, each with a test: AI features waiting for a frame that never loads, Arabic PDFs read backwards, Focus hiding or flashing text on pages that change, Listen skipping the first post, and page text being sent when a card field was scrolled out of view.

## Still open

| What | Serious |
| :--- | :--- |
| Lines that start with a capital letter can become separate paragraphs in narrow PDF columns | Low |
| Hindi PDFs printed by Chrome lose some joined letters inside the file, which cannot be recovered. Arabic with vowel marks can break into loose letters | Medium |
| Table rows in a PDF run together | Medium |
| A numbered title of normal size and more than 12 letters, such as "Exercise number 1", can be taken for a page header when it repeats at the top of three PDF pages | Low |
| Someone who knows an address can use up its email codes for 15 minutes at a time, and sign-up says when an address has an account | Low |
| Plain language leaves text alone on sites that put it in plain boxes instead of paragraphs. Listen and Ask do read it | Medium |
| A cookie banner made of a plain box is hidden while Focus is on | Low |
| A paragraph of more than about 7,000 characters is not rewritten. The reader is told | Low |

Not tested: real AI answers, real email, real screen readers, touch screens, online voices, locked PDFs, and PDFs from Word. Hindi and Tamil texts still need a native speaker.

## Round 1 by feature

| Feature | State | Critical | High | Medium | Low |
| :--- | :--- | ---: | ---: | ---: | ---: |
| 1. Setup | fixed | 0 | 1 | 6 | 4 |
| 2. Adapt and Restore | fixed | 0 | 2 | 9 | 11 |
| 3. Colours and text | fixed | 0 | 7 | 10 | 5 |
| 4. Listen | fixed | 0 | 5 | 2 | 0 |
| 5. Focus | fixed | 0 | 5 | 2 | 1 |
| 6. Plain language and AI permission | fixed | 0 | 4 | 5 | 3 |
| 7. Explain a word | fixed | 0 | 2 | 2 | 3 |
| 8. Ask about a page | fixed | 0 | 2 | 4 | 2 |
| 9. PDF reader | fixed | 0 | 2 | 7 | 3 |
| 10. Toolbar menu | fixed | 0 | 0 | 3 | 2 |
| 11. Settings | fixed | 0 | 1 | 3 | 3 |
| 12. Accounts | fixed | 0 | 1 | 6 | 5 |
| 13. Keyboard and screen readers | fixed | 0 | 0 | 4 | 5 |
| 14. Hindi and Tamil | fixed | 0 | 0 | 1 | 2 |
| 15. Website and policies | fixed | 0 | 0 | 3 | 1 |
| 16. Security | fixed | 0 | 1 | 5 | 6 |

## 1. Setup

| No. | Serious | What goes wrong | Where |
| :--- | :--- | :--- | :--- |
| 1.1 | High | Running setup again replaces Soft green, Yellow on black and Black on white with the website's own colours, without saying so | onboarding.js:29 |
| 1.2 | Medium | The click test counts reading time, so people who click easily are told the dot was hard to hit | onboarding.js:109 |
| 1.3 | Medium | Saving setup overwrites newer settings made in another tab | onboarding.js:154 |
| 1.4 | Medium | Unsaved answers from earlier beat the saved settings the next time setup opens in that tab | onboarding.js:155 |
| 1.5 | Medium | The last step says the settings apply although changes were not saved (Back, change, Forward) | onboarding.js:139 |
| 1.6 | Medium | In a small or zoomed window the Continue bar covers the terms box while it has focus | onboarding.html:71 |
| 1.7 | Medium | Extra large text, or Tamil, runs off the side in a narrow window (32 to 210 pixels) | onboarding.html:10, ui.css:38 |
| 1.8 | Low | The click test changes Larger buttons for someone who already chose it, also when done by keyboard | onboarding.js:127 |
| 1.9 | Low | The reason under Larger buttons stays when the box is changed by hand | onboarding.js:130 |
| 1.10 | Low | The button says "Create your account" to someone who is signed in | onboarding.html:172 |
| 1.11 | Low | An address such as #2.5 shows an empty page | onboarding.js:7 |

## 2. Adapt and Restore

| No. | Serious | What goes wrong | Where |
| :--- | :--- | :--- | :--- |
| 2.1 | High | With plain language on: Adapt, Restore, then double-click Adapt loses the original text. Restore then shows the AI text until the page is reloaded. The page is also sent to the AI twice | content.js:172 |
| 2.2 | High | "Larger text" makes text smaller on many sites (18 to 15 pixels at 1.5×, headings 48 to 30) | styles.css:45 |
| 2.3 | Medium | Text in a div, or inside a web component, does not grow | styles.css:45 |
| 2.4 | Medium | The toolbar moves the page around on sites with a flex or grid body (footer jumped 249 pixels) | content.js:561 |
| 2.5 | Medium | The toolbar disappears for good after about 20 page changes on some sites | content.js:93 |
| 2.6 | Medium | Adapt loses the reader's place on long pages | content.js:78 |
| 2.7 | Medium | Restore throws away text that the page updated after the rewrite | content.js:136 |
| 2.8 | Medium | Content in frames is not adapted, and nothing says so | manifest.json |
| 2.9 | Medium | The toolbar covers buttons at the end of a page, with no way to reach them | content.js:498 |
| 2.10 | Medium | The toolbar is off screen on sites with a transform or filter on the body | content.js:608 |
| 2.11 | Medium | Text shrinks below its normal size when a site rewrites the style of the html tag | content.js:81 |
| 2.12 | Low | A restored page is adapted again when a different site is added to the list | content.js:762 |
| 2.13 | Low | A double-click on Adapt leaves the page adapted instead of restoring it | content.js:172 |
| 2.14 | Low | The AI question stays open after Restore, and Agree still sends the page | content.js:143 |
| 2.15 | Low | The toolbar appears although AdaptAI was switched off while the page was loading | content.js:781 |
| 2.16 | Low | The toolbar cannot be clicked while the page shows a modal dialog | content.js:608 |
| 2.17 | Low | The toolbar and dark background are printed | styles.css |
| 2.18 | Low | The first-page tip does not fit a small window | content.js:509 |
| 2.19 | Low | The first-page tip is wrong after Restore | content.js:669 |
| 2.20 | Low | Adapt says it worked when no setting is on | content.js:129 |
| 2.21 | Low | The English toolbar is mirrored on right-to-left pages | content.js:561 |
| 2.22 | Low | Restore leaves an empty style attribute on the html tag | content.js:81 |

## 3. Colours, text size, spacing, font and larger buttons

| No. | Serious | What goes wrong | Where |
| :--- | :--- | :--- | :--- |
| 3.1 | High | With Larger buttons on, a click on the lower part of a link in a list opens the next link | styles.css:47 |
| 3.2 | High | Text disappears in dark themes when a page changes a background by style, a late style sheet or hover | content.js:778, 108 |
| 3.3 | High | Text over a background picture becomes unreadable (light picture in dark themes, dark picture in light themes) | content.js:62 |
| 3.4 | High | Text disappears when the background is drawn by ::before or ::after | content.js:58 |
| 3.5 | High | Pictures and videos under a see-through layer are hidden in every theme. Pop-ups with a dimmed backdrop hide the page | content.js:63 |
| 3.6 | High | All text in a box with a fade-out mask disappears in every theme | content.js:61 |
| 3.7 | High | Text inside web components is unreadable in dark themes | content.js:58 |
| 3.8 | Medium | A background that turns into a gradient later is missed | content.js:59 |
| 3.9 | Medium | Black svg icons disappear in dark themes | styles.css:21 |
| 3.10 | Medium | Bar charts and on/off switches made with background colours disappear | styles.css:17 |
| 3.11 | Medium | A focus outline chosen by the site disappears in dark themes | styles.css:21 |
| 3.12 | Medium | Adapt throws away the colours just chosen in the Colours menu | content.js:119, 208 |
| 3.13 | Medium | OpenDyslexic breaks icon fonts on links and buttons | styles.css:31 |
| 3.14 | Medium | OpenDyslexic misses text in div and span with a font of their own | styles.css:31 |
| 3.15 | Medium | Larger buttons pushes the last buttons out of tight toolbars | styles.css:42 |
| 3.16 | Medium | Larger text, spacing and OpenDyslexic cut off text in boxes of a fixed size | styles.css:31 |
| 3.17 | Medium | Larger text leaves buttons, inputs, labels and table cells small | styles.css:34 |
| 3.18 | Low | Transparent text over a picture of a page becomes visible, so words are doubled | styles.css:22 |
| 3.19 | Low | Placeholder text stays pale | styles.css |
| 3.20 | Low | The Colours menu comes before its button in the Tab order (seen by the tester and in the code, not repeated by me) | content.js:592 |
| 3.21 | Low | The Colours menu stays open after a click outside it or Escape on the page | content.js:656 |
| 3.22 | Low | Larger buttons skips links that look like buttons, and summary | styles.css:42 |

## 4. Listen

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 4.1 | High | Using any other tab stops the reading, with a false message about voices |
| 4.2 | High | Listen in a second tab stops both tabs |
| 4.3 | High | Pages whose text is in div tags cannot be read |
| 4.4 | High | Listen skips tables, text in div, and list items that hold a sub-list, without saying so |
| 4.5 | High | On pages with several articles only one is read, and not the first |
| 4.6 | Medium | Reading goes on with text that the page removed |
| 4.7 | Medium | Reading a selection joins words and reads hidden text |

## 5. Focus

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 5.1 | High | Focus can make the whole page blank |
| 5.2 | High | With the keyboard, many paragraphs can never get the focus |
| 5.3 | High | Focus hides all other posts on a page with several articles |
| 5.4 | High | Dialogs of the site are invisible in Focus |
| 5.5 | High | On sites that scroll inside a box, everything on screen stays dimmed |
| 5.6 | Medium | Links and form fields used with the keyboard stay dimmed |
| 5.7 | Medium | A page with a clock, ticker or adverts takes the focus away every second |
| 5.8 | Low | Focus switched on during reading dims the paragraph being read |

## 6. Plain language and AI permission

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 6.1 | High | A second AI press while the permission question is open makes the question vanish, and all AI features stay dead until the page is reloaded |
| 6.2 | High | Only the first 15 paragraphs are rewritten, and the reader is told the page is done |
| 6.3 | High | Page text is sent although a payment or password form is on the page |
| 6.4 | High | Links disappear from rewritten text |
| 6.5 | Medium | One very long paragraph stops the rewrite of everything after it |
| 6.6 | Medium | After a view change the new text cannot be put in plain language |
| 6.7 | Medium | A slow answer for the old view is announced as done on the new one |
| 6.8 | Medium | Each extra press sends the page again |
| 6.9 | Low | A link can be put on part of another word |
| 6.10 | Low | Listen keeps reading the old text during a rewrite |
| 6.11 | Low | Keyboard position is lost after the permission question |
| 6.12 | Medium | In a small or zoomed window the top of the permission question cannot be read |

## 7. Explain a word

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 7.1 | High | A slow answer for one word is shown under another word |
| 7.2 | High | Words typed in a form or editor get an Explain button, and pressing it sends them |
| 7.3 | Medium | The meaning stays small with Larger text on |
| 7.4 | Medium | A long meaning runs out of a low or zoomed window, with its close button |
| 7.5 | Low | The button and the card stay in place when the page scrolls |
| 7.6 | Low | With the card open, another word cannot be explained, also not after closing |
| 7.7 | Low | Keyboard position is lost when the card closes |

## 8. Ask about a page

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 8.1 | High | Answers miss tables, text in div and list items with a sub-list |
| 8.2 | High | Long pages: only the first part is used, and nothing says so |
| 8.3 | Medium | If the language is changed while the permission question is open, Ask is dead until the page is reloaded |
| 8.4 | Medium | The selected text stays attached to every later question |
| 8.5 | Medium | A long answer opens at its end |
| 8.6 | Medium | After an error the question must be typed again |
| 8.7 | Low | Questions over 500 characters are cut without a word |
| 8.8 | Low | With the small toolbar, the focus is lost after Escape |

## 9. PDF reader

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 9.1 | High | Chapter headings disappear without a word |
| 9.2 | Medium | Lines that hold only a number disappear |
| 9.3 | High | Listen reads a PDF in the wrong language |
| 9.4 | Medium | Double-spaced documents fall apart, one paragraph per line |
| 9.5 | Medium | List items and short lines run together |
| 9.6 | Medium | After a PDF opens there is no button to open another |
| 9.7 | Medium | A slow first file replaces the file chosen last |
| 9.8 | Medium | One broken page stops the whole file, with no message |
| 9.9 | Low | A PDF with % in its address does not open |
| 9.10 | Low | Hyphens in compound words are lost |
| 9.11 | Low | Plain language button is missing for a second file |
| 9.12 | Medium | Arabic lines break in the middle and words get extra spaces (needs browser) |

## 10. Toolbar menu

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 10.1 | Medium | Choosing "My usual settings" deletes the site's own settings for good |
| 10.2 | Medium | The site list cannot be used with the arrow keys (needs browser) |
| 10.3 | Medium | The icon keeps saying "Off" after AdaptAI is switched on again |
| 10.4 | Low | A page that is still opening is called blocked |
| 10.5 | Low | "What AdaptAI changes" lists changes for a site that is left alone |

## 11. Settings

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 11.1 | High | Any change overwrites settings made elsewhere |
| 11.2 | Medium | Removing one site undoes changes to other sites |
| 11.3 | Medium | Emptying the server address sends the old sign-in to another server |
| 11.4 | Medium | One change in settings skips setup and the terms |
| 11.5 | Low | Bad server addresses are saved |
| 11.6 | Low | Saving the same address signs the reader out |
| 11.7 | Low | One-site page has no way back, and takes the look of the site |

## 12. Accounts

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 12.1 | High | Deleting an account wipes its usage, so the spending limits can be passed |
| 12.2 | Medium | An address can be confirmed for an account with a stranger's password |
| 12.3 | Medium | Old sign-ins work again after delete and a new sign-up |
| 12.4 | Medium | A sign-in with the old password during a reset gives a token that survives the reset |
| 12.5 | Medium | A late reply to an old AI request signs out the new sign-in |
| 12.6 | Medium | AI failures use up the daily allowance |
| 12.7 | Medium | Forgot password says a code was sent when email is not set up |
| 12.8 | Low | A double-click on Create account shows an error although it worked |
| 12.9 | Low | Sign-up reports failure although the account was made |
| 12.10 | Low | Signing up again after a week can lose the new account |
| 12.11 | Low | A busy database during the daily clean-up can stop the server |
| 12.12 | Low | The same accented email or password typed on another system is refused |

## 13. Keyboard and screen readers

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 13.1 | Medium | A Hindi or Tamil toolbar is read with the voice of the page |
| 13.2 | Medium | The focus is lost when a control disappears (needs browser) |
| 13.3 | Medium | Nothing is announced when a PDF has opened (needs browser) |
| 13.4 | Medium | Six buttons in settings are called only "Less" and "More" |
| 13.5 | Low | The question about AI does not have its text read out |
| 13.6 | Low | Main button says "Restore, pressed" |
| 13.7 | Low | The main switch has another name than the words beside it |
| 13.8 | Low | Line spacing slider says 1.2 when it means "as on the page" |
| 13.9 | Low | The small toolbar hides Stop while reading aloud |

## 14. Hindi and Tamil

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 14.1 | Medium | The Hindi AI consent says that only the chosen text is sent |
| 14.2 | Low | Icon badge, tooltip and extension description stay English |
| 14.3 | Low | Some errors stay English |

## 15. Website and policies

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 15.1 | Medium | Explain sends the whole paragraph, not "the word and its sentence" |
| 15.2 | Medium | Text is sent from some pages that show a password or card field |
| 15.3 | Medium | Readers are never asked again when the terms change |
| 15.4 | Low | Without script, eight buttons do nothing |

## 16. Security

| No. | Serious | What goes wrong |
| :--- | :--- | :--- |
| 16.1 | High | Any website can press the toolbar: it can agree to AI for the user, ask its own questions and read the answers |
| 16.2 | Medium | Password guessing on one account has no limit across addresses |
| 16.3 | Medium | Page text is sent from pages whose password or card field is in a frame or web component |
| 16.4 | Medium | A website can use the account API through a visitor's browser |
| 16.5 | Medium | Forgot password reveals who has an account |
| 16.6 | Medium | The inbox limit can be avoided with the form name<address> |
| 16.7 | Low | A stranger can block someone's code and reset |
| 16.8 | Low | Page text can still imitate the end tag of the fence |
| 16.9 | Low | A request finished after deletion still calls the AI and leaves a usage row |
| 16.10 | Low | Objects in place of text, and some signed text, give a 500 |
| 16.11 | Low | The release job gives write rights to install scripts and an unpinned action |
| 16.12 | Low | A PDF whose address holds a bare % cannot be opened |
