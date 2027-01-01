# Changes

## 0.1.3, early preview

- Removing a pad or a song asks first. "Keep it" is the button that Enter and Escape press, and the second half of a double click does not count as a yes. Before, one click removed it together with TalkMix's copy of the sound.
- A Mute button at the top of the window, beside the line that says whether friends can hear you. It is always in sight and turns red while you are muted. The small one in "Who hears what" is still there and is the same switch.
- An installer: one file, `TalkMix-<version>-setup.exe`. It installs TalkMix for the person who is signed in, without administrator rights, with a Start menu entry, a Desktop shortcut and an entry in the list of installed apps. The zip is still there and holds the same files.
- Running the setup of a newer version updates TalkMix. The new files are unpacked next to the old folder and take its place only when they are complete, so a failed or cancelled update leaves the version you had. Sounds and settings are not touched. Files in the folder that the setup did not install are kept.
- While TalkMix runs from the folder, the setup and the uninstaller ask you to close it. They never end it by force.
- Uninstalling removes only what the setup installed. Your sounds and settings stay, unless you tick a box that says it cannot be undone.
- VB-CABLE is not in the setup, and the setup does not download or install it. Its last page says that you need it, and has a button that opens its maker's page.
- The setup is not signed, so Windows may show "Windows protected your PC" or block it. The README and `START HERE.txt` say how to compare its SHA-256 with the release page.
- It can run without a window (`--quiet`, with an exit code and a log), see "Install" in the README.
- `helper\make-setup.js` makes the setup from the zip that `helper\pack.js` made, with the C# compiler that comes with Windows. Its source is `helper\setup.cs`. The icon is drawn by code.
- An installed TalkMix that is not complete now says "Run the TalkMix setup again" instead of "Unpack the whole zip". Running the setup again also repairs an install whose list of files was lost.
- A new test, `test\setup-test.js` (`npm run test:setup`). `npm test` does not run it.
- Tried, always without showing the window. On one PC, in throwaway folders: installing, updating, failed and cancelled updates and removing. On a second PC (Windows 10), in the usual folder with the shortcuts and the entry in the list of installed apps: installing, a hidden start, updating from 0.1.1 to 0.1.2 and uninstalling. Not tried when this was written: a person using the window, "Start TalkMix now", clicking the shortcuts, and what Windows says about a downloaded setup.
- Phone remote: the phone's page can be put on the phone's Home screen as an app.
  - A phone's browser now gets what it asks for when a page is added to the Home screen: the name TalkMix, the page's colours, and four pictures of an icon (a white microphone on blue). The icon is drawn by code when the phone remote starts (`phone\home.js`). No picture file comes with TalkMix for it.
  - A paired phone shows a short hint above the pads until **Got it** is tapped. It says where to look: in Chrome the menu and "Add to Home screen", in Samsung Internet the menu and "Home screen", which may be under "Add page to". The names of these menus were not checked on a phone. A page that already runs as an app does not show the hint.
  - What to expect: in Chrome the icon opens an ordinary tab with the address bar, because the link is not encrypted. Chrome's code and documents say so. What Samsung Internet does is not known.
  - The pairing screen of a page that runs as an app says that some phones keep the Home screen's page apart from the browser, so the code is asked for once more. Such a phone is listed in TalkMix with "(Home screen)" after its name, so its two lines can be told apart.
- Phone remote: a **Full screen** button beside the title hides the browser's address bar.
  - It has to be tapped each time the page is opened. You leave full screen the way your phone does it for other pages; loading the page again leaves it too. A phone that refuses is told so on the page.
  - While full screen is on, the button and the Home screen hint are not shown. The button comes back when it is left; the hint comes back when the page is loaded again, so that no pad moves when full screen ends. The button is not there in a browser that cannot do it, nor when the page runs as an app.
  - It keeps its distance from "Remove this phone", which does not move when full screen comes or goes. On a phone held sideways both are at the end of the Music tab.
  - "Remove this phone" no longer takes a second tap within half a second of the first, so a double tap does not remove the phone.
  - A tab that is full screen is not taken for an app: the hint is not closed by it, and the phone is not listed with "(Home screen)".
- Phone remote: the page no longer needs the browser's own buttons.
  - The banner "Cannot reach TalkMix" has a **Reload** button. It loads the page again only if TalkMix answers. After a try without an answer the banner also says that the PC may have a new address: point the camera at the square in TalkMix again.
  - That banner, and the line that says TalkMix's window is not open, now lie over the title line. Before, they pushed the pads down when they came, so a thumb could land on the wrong pad. While one is shown, "Remove this phone" and "Full screen" are under it. When **Reload** goes by itself, a tap that lands where it was within the next 0.7 seconds is not taken.
  - A long press no longer marks text or opens the browser's menu. The boxes to type in are as before.
  - The pairing screen and the banner keep clear of the notch and the gesture bar, as the rest of the page did before. On a phone held sideways the background of the row with the tabs runs to the edge of the screen.
- Phone remote: five new addresses, all GET, all given without a phone's key because a browser cannot send one with them: `/app.webmanifest`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png` and `/apple-touch-icon.png`. They are the same bytes on every PC and say nothing about this one, the pads or pairing, and they pass the same checks as the page. The page may now fetch its name and its icon from its own address, and still nothing from anywhere else. SECURITY.md has the details.
- Phone remote: every reply TalkMix makes, also "not found", "not paired" and "forbidden", now tells the browser not to hand it to another website (`Cross-Origin-Resource-Policy: same-origin`). Without that, a website open on the same Wi-Fi could have told the new addresses from ones that do not exist, and so that this is TalkMix.
- If you use none of this, a paired phone still sees the hint once and the new button, and its browser fetches the name and one picture of the icon with the page. The page is about 11 KB larger. The phone remote does not start when `phone\home.js` is missing; TalkMix then says that a file is missing.
- `helper\pack.js` makes no package without `phone\home.js` or `phone\addr.js`: the phone remote cannot start without them.
- New checks in `test\phone-test.js` (the name and the icon, pixel by pixel; the hint; the banner; the page as an app window with a pretended notch; full screen in a tab) and in `test\gate-test.js` (a website and a browser add-on are refused the new addresses; `helper\pack.js` asks for every file of TalkMix's own that the server loads). The pinned list of the phone remote's addresses has the five new ones.
- Not tried: a real phone with any of this. "The phone" was a hidden test browser on this PC.
- Not done: an encrypted link. Without one Chrome does not open the icon as a full-screen app, the page cannot keep the screen on, and nothing works while TalkMix cannot be reached.

## 0.1.2, early preview

- Fixed, and 0.1.1 had this fault: when whoever asked for a sound file hung up at once, the server left that file open, and an error went to its last resort without a word. A program on this PC that asked for sound files and hung up could do that. So could a paired phone, by skipping song after song. After some thousands of files left open, TalkMix could open no more: no sound and no saving until it was started again. The server now opens no file for someone who is gone, and closes the one it opened.
- Fixed: when TalkMix's window connected again while its old connection still stood, the old one stayed on the server's list for a moment. It is now taken off at once.
- Phone remote: a paired phone can now see and do more, and its page has a Music tab.
  - It can ask for everything it shows in one answer (`GET /deck`): the pads, the names of the songs and which of them had lost their file when TalkMix last looked, which song is loaded, whether it is paused and how far in it is, the two music levels, Shuffle and Repeat. `GET /pads` answers as before.
  - It can start a song it picks (`POST /cmd` with `{"type":"music","action":"play","id":"<song id>"}`). A button tool on this PC can send the same command to `/api/cmd`. A browser add-on cannot.
  - It can change four settings (`POST /set`): Shuffle, Repeat, and "They hear" and "You hear" for the music. A level goes to the next ten at a time (57 goes up to 60, or down to 50) and never goes above 100 from a phone. The phone sends "up" or "down", never a number. All phones together get 10 changes in 2 seconds; one phone can use up all ten, and the others are then refused until it stops. No other setting can be changed from a phone.
  - It still cannot jump to a place inside a song, add or remove anything, or read a file name or a path.
- TalkMix's window now tells the server which song is loaded, whether it is paused and where it is (`POST /api/now`, with the window's key). The server keeps that in memory only and gives it to paired phones only: it is not in the settings and no news is sent for it.
- A music command the window does not know now does nothing. Before, it was taken for "previous song".
- On a Wi-Fi that is not encrypted, a listener can read what a phone is shown, and with a copied key do what a phone can. SECURITY.md and "Phone remote" in the README list all of it.
- The page on the phone has two tabs at the bottom now: **Pads** and **Music**. One tap swaps them; nothing is loaded for it. The open tab is kept until that browser tab is closed, so the page comes back to it after it was loaded again.
  - Pads: a search box and one button per pad, as before. A line above the bar shows the song that is loaded and its time; a tap on it opens Music.
  - Music: the list of songs (a tap plays that song from its start; the loaded one is marked "playing" or "paused"; one whose file is missing is dimmed), and a panel with the song's name and time, a progress line that only shows, Shuffle, Repeat, and "They hear" and "You hear" with a minus and a plus button each.
  - Previous, play or pause, next and "Stop all" are on both tabs. Play or pause now shows what a tap will do. "Stop all" stops every pad, as before; it does not stop the music.
  - The page asks `GET /deck` every 4 seconds while it is on screen and after every tap, and counts the song's time itself in between. When an answer does not come, the time and the progress line are hidden, and the play or pause sign and the mark on the song go pale.
  - Every tap flashes at once and buzzes for a moment where the phone allows it, before TalkMix has answered. One that is then refused, or gets no answer, shakes, and a line at the top of the page says why. That line lies over the title, not over the search box or a song, and a tap on it goes to what is under it.
  - "Remove this phone" moved to the top right. It still asks twice.
  - Held sideways (under 480 px high) the tabs, play or pause and "Stop all" share one row, and previous, next and "Remove this phone" are in the Music tab.
  - On a screen under 700 px high the panel is at the top of the Music tab and scrolls away with the list, and the two levels are folded away behind a button, "Loudness". While the songs are searched there, the panel makes room. From 700 px high the panel stays at the bottom of the tab with the levels on show.
  - The numbers of the two levels are shown with "%", as on the PC.
  - A pull down no longer loads the page anew (not tried on a real touch screen).
  - `GET /pads` is still answered as before, but the page no longer uses it.
- If you use none of this, three things are still different. TalkMix's window now sends the server a short report when a song starts, pauses, is moved or ends, and every 15 seconds while a song is loaded; it stays on this PC. A music command the window does not know does nothing. And a phone that only presses pads gets the new page with its two tabs; the old page is gone.
- New checks for all of this:
  - `test\gate-test.js`: the file left open, the old connection, and that only the window may report what is playing.
  - `test\phone-test.js`: what a paired phone can see and do, and what it cannot. The list of the four settings and the list of the phone remote's addresses are pinned word for word; "up" and "down" are refused for every other level; the 2 seconds of the shared limit. The page in a hidden browser at four screen sizes, with 40 pads and 30 songs, one of them with a name of 80 letters and no space: it asks every 4 seconds while it is seen and not at all while it is not; the search on a small screen; a tap that gets no answer.
  - `test\e2e.js`: the phone's page with TalkMix's real page as the window, both hidden and muted, and the window's reports: one that fails is sent again, never two at once, said again after a new connection, every 15 seconds, the next song at the end of one.
- Not tried: a real phone with the new page. "The phone" was a hidden test browser on this PC at four screen sizes (320x568, 384x854, 412x915, 854x384, and 360x640 for the search) and the tests' own requests, and the window was a stand-in or TalkMix's real page in a second hidden, muted test browser. The buzz on a tap, a screen reader, a pull down on a real touch screen, the on-screen keyboard and an iPhone were not tried.

## 0.1.1, early preview, the first ready-made download

- Starter sounds and songs. The first time TalkMix starts it adds 8 sounds to the pads and 3 songs to Music, so a new deck is not empty. A deck that already exists is not changed.
- They are made by code in the new `starter` folder when they are needed. No sound files, no samples and no recordings come with TalkMix for them. The first start takes a moment longer because of this.
- "Add the starter sounds" under "Devices & setup" brings back the ones you removed. It never adds one twice. A starter sound that lost its file gets its sound back. The same button is offered where the pads or the music list are empty.
- Only TalkMix's own page and programs on this PC can ask for them. A browser add-on, a web page and the phone remote cannot.
- A new test, `test\starter-test.js`. `npm test` runs it too. The other tests start TalkMix with the starter set switched off (`TALKMIX_NO_STARTER=1`), so they check what they checked before.
- Not done yet: nobody has listened to the starter sounds. They were checked by numbers only.
- A ready-made download can now be made: one zip with the whole source, the two built programs and a copy of Node.js. You unpack it and double-click `TalkMix.exe`. Node.js does not have to be installed for it. VB-CABLE is not in the zip and is still needed.
- `helper\pack.js` makes that zip. It refuses when a built program is missing or older than its source, when Node's licence text is not given, or when it finds details of your PC in the files.
- `TalkMix.exe` now uses the Node.js in the folder `node` next to it when there is one, and the installed Node.js otherwise.
- The messages of `TalkMix.exe` say in plain words what to do. There is a new one for the most common mistake: TalkMix was started from inside the zip, or its folder is not complete.
- `START HERE.txt`, a guide for someone who has never seen TalkMix. It is at the top of the ready-made download. It names every Windows question at the step where it shows up, and says how to put Discord back as it was.
- `helper\pack.js` prints every file it packed, so that a file that does not belong is seen before the zip is sent. It leaves out an earlier download that was unpacked in the source folder, a `.git` file, `.env` files and a `.claude` folder. It refuses an `--out` folder that is a folder of the source with other files in it, and a `node.exe` that is not signed by the OpenJS Foundation. A zip and a folder from an earlier run are replaced only when the new ones are complete.
- "Devices & setup" now says where VB-CABLE comes from, for a PC that does not have it yet.
- The README and `START HERE.txt` give one address for VB-CABLE, recommend "Default" as the input device in Discord, and say that the Discord settings stay changed until you change them back.
- Tried on a second PC: the zip was unpacked and `TalkMix.exe` was started there, hidden, with no Node.js to be found except the one in the zip. It used that one, and the starter sounds were there. Without the folder `node` it used the installed Node.js. Not tried there: the window, the virtual cable, a call, and the Windows warning on a downloaded copy.
- Not done yet: the VB-CABLE page, its installer and Discord were not looked at again for `START HERE.txt`. Removing VB-CABLE was not tried.

## 0.1.0, early preview

First public version of the source. No installer and no ready-built download.

What is in it:

- Sound pads, a music player and the sound of one program, mixed with your voice and sent into a virtual audio cable, with separate "They hear" and "You hear" levels.
- System-wide hotkeys for pads and for "Stop all".
- The virtual cable is made the Windows default microphone while TalkMix is open, and the old microphone is put back when it closes.
- A Firefox add-on to switch Firefox sound on and off, choose which tabs are heard, and play pads.
- A phone remote on the home Wi-Fi, paired with a code or a square code.
- Commands for button tools through a web request on this PC.
- Tests. Most of them run with hidden browsers and a throwaway data folder; the README says which ones use your real devices.

The Firefox add-on has its own version number (1.0.0).

Built and tried on one PC only. See "State of the project" in the README.
