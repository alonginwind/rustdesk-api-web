import Websock from '@/utils/webclient/websock'
import * as rendezvous from '@/utils/webclient/rendezvous'
import * as message from '@/utils/webclient/message'
import { ElMessageBox } from 'element-plus'
import { T } from '@/utils/i18n'
import { useAppStore } from '@/store/app'



const app = useAppStore()

export const toWebClientLink = async (row) => {
  let popup
  let timer
  try {
    const config = app.setting.rustdeskConfig
    const api = new URL(config.api_server)
    if (api.origin !== window.location.origin || api.protocol !== 'https:' ||
        api.username || api.password || api.pathname !== '/' || api.search || api.hash) {
      throw new Error('请从与 API Server 相同的 HTTPS 域名登录后台')
    }
    const token = localStorage.getItem('access_token')
    localStorage.removeItem('option:local:access_token')
    localStorage.removeItem('option:local:user_info')
    if (!token) throw new Error('请先登录管理后台')
    if (!config.id_server || !config.key || !row.id) {
      throw new Error('服务器配置或设备 ID 不完整')
    }

    // Open during the click event, before awaiting, to avoid popup blocking.
    popup = window.open('about:blank', '_blank')
    if (!popup) throw new Error('请允许此站点打开 Web Client 窗口')
    popup.opener = null
    const controller = new AbortController()
    timer = setTimeout(() => controller.abort(), 10000)
    const response = await fetch(`${api.origin}/api/user/info`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) throw new Error('后台会话验证失败，请重新登录后重试')
    const user = await response.json()
    if (!user || typeof user.name !== 'string' || !user.name || user.error) {
      throw new Error('用户信息响应无效，请检查 API')
    }
    if (localStorage.getItem('access_token') !== token) {
      throw new Error('登录账号已变化，请重新打开 Web Client')
    }
    if (popup.closed) throw new Error('Web Client 窗口已关闭')

    localStorage.setItem('custom-rendezvous-server', config.id_server)
    localStorage.setItem('relay-server', config.relay_server || '')
    localStorage.setItem('api-server', api.origin)
    localStorage.setItem('key', config.key)
    localStorage.setItem('option:local:user_info', JSON.stringify({
      name: user.name,
      display_name: user.display_name || null,
      avatar: user.avatar || null,
      status: user.status,
      is_admin: user.is_admin,
      info: user.info || {},
    }))
    localStorage.setItem('option:local:access_token', token)
    popup.location.replace(`${api.origin}/webclient/#/${encodeURIComponent(row.id)}`)
  } catch (error) {
    if (popup && !popup.closed) popup.close()
    // If navigation/storage failed after the copy, remove the partial session.
    localStorage.removeItem('option:local:access_token')
    localStorage.removeItem('option:local:user_info')
    const message = error.name === 'AbortError'
      ? '验证登录超时，请重试'
      : (error.message || '无法打开 Web Client')
    await ElMessageBox.alert(message, 'Web Client')
  } finally {
    clearTimeout(timer)
  }
}

export async function getPeerSlat (id) {
  const [addr, port] = app.setting.rustdeskConfig.id_server.split(':')
  if (!addr) {
    return
  }
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new Websock(`${scheme}://${addr}:21118`, true)
  await ws.open()
  const conn_type = rendezvous.ConnType.DEFAULT_CONN
  const nat_type = rendezvous.NatType.SYMMETRIC
  const punch_hole_request = rendezvous.PunchHoleRequest.fromPartial({
    id,
    licence_key: app.setting.rustdeskConfig.value.key || undefined,
    conn_type,
    nat_type,
    token: undefined,
  })
  ws.sendRendezvous({ punch_hole_request })
  //rendezvous.RendezvousMessage
  const msg = (await ws.next())
  ws.close()
  console.log(new Date() + ': Got relay response', msg)
  const phr = msg.punch_hole_response
  const rr = msg.relay_response
  if (phr) {
    if (phr?.other_failure) {
      this.msgbox('error', 'Error', phr?.other_failure)
      return
    }
    if (phr.failure != rendezvous.PunchHoleResponse_Failure.UNRECOGNIZED) {
      switch (phr?.failure) {
        case rendezvous.PunchHoleResponse_Failure.ID_NOT_EXIST:
          ElMessageBox.alert(T('IDNotExist'), T('Error'))
          break
        case rendezvous.PunchHoleResponse_Failure.OFFLINE:
          ElMessageBox.alert(T('RemoteDesktopOffline'), T('Error'))
          break
        case rendezvous.PunchHoleResponse_Failure.LICENSE_MISMATCH:
          ElMessageBox.alert(T('KeyMismatch'), T('Error'))
          break
        case rendezvous.PunchHoleResponse_Failure.LICENSE_OVERUSE:
          ElMessageBox.alert(T('KeyOveruse'), T('Error'))
          break
      }
    }
    return false
  } else if (rr) {
    const uuid = rr.uuid
    console.log(new Date() + ': Connecting to relay server')

    const _ws = new Websock(`${scheme}://${addr}:21119`, false)
    await _ws.open()
    console.log(new Date() + ': Connected to relay server')
    const request_relay = rendezvous.RequestRelay.fromPartial({
      licence_key: app.setting.rustdeskConfig.key || undefined,
      uuid,
    })
    _ws.sendRendezvous({ request_relay })

    //暂不支持pk
    const public_key = message.PublicKey.fromPartial({})
    _ws?.sendMessage({ public_key })
    // const secure = (await this.secure(pk)) || false;
    // globals.pushEvent("connection_ready", { secure, direct: false });
    while (true) {
      const msg = (await _ws?.next())
      console.log('msg', msg)
      if (msg?.hash) {
        console.log('hash msg.....', msg.hash)
        _ws.close()
        return msg.hash
      }
    }
    return false
  }

}

export function getV2ShareUrl (token) {
  return `${app.setting.rustdeskConfig.api_server}/webclient/#/?share_token=${token}`
}
