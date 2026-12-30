import { zip } from '../addons/archive.js'
import { siteTemplate } from '../siteArchive.js'

export function genericSiteArchive(version: string, buildVersion?: string) {
  const image = Buffer.from('inert launcher fixture ' + version + (buildVersion === undefined ? '' : ' ' + buildVersion))
  const notices = [
    'UnityDoorstop.md', 'Earth.md', 'react.txt', 'react-dom.txt', 'scheduler.txt', 'lucide-react.txt',
    'Microsoft.Web.WebView2-LICENSE.txt', 'Microsoft.Web.WebView2-NOTICE.txt',
    'Microsoft.NETCore.App.Runtime.win-x64-LICENSE.txt',
    'Microsoft.NETCore.App.Runtime.win-x64-THIRD-PARTY-NOTICES.txt',
    'Microsoft.WindowsDesktop.App.Runtime.win-x64-LICENSE.txt'
  ]
  return zip({
    'Zhuguang.exe': image,
    '先读我.txt': 'fixture',
    'LICENSE.txt': 'fixture',
    ...Object.fromEntries(notices.map(name => ['licenses/' + name, name])),
    'site-template.json': siteTemplate(image, version, buildVersion)
  })
}
