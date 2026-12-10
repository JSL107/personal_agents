export const HOME_DIRECTORY_PORT = Symbol('HOME_DIRECTORY_PORT');

// 이 프로세스를 띄운 사용자의 실제 홈 디렉터리. 설정 경로가 홈 전체를 열지 않는지 가를 때 쓴다.
export interface HomeDirectoryPort {
  realHomeDir(): string;
}
